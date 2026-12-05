import { guards } from '$lib/server/lucia';
import { openRouteService, tisseo } from '$lib/server/traveltime';
import { ENSEEIHT } from '$lib/utils';
import { error, redirect } from '@sveltejs/kit';
import { renameSync } from 'fs';
import path from 'path';
import type { Actions, PageServerLoad } from './$types';
import {
	writePhotosToDisk,
	deletePhotosFromDisk,
	copyPhotos,
	photoFileIsUsable
} from '$lib/server/photos';
import { prisma } from '$lib/server/prisma';
import { log } from '$lib/server/logging';
import { sendMail } from '$lib/server/mail';
import { appartmentTitle } from '$lib/types';
import { EDITABLE_FIELDS } from '$lib/appartmentDiff';
import * as appartmentDiff from '$lib/appartmentDiff';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const { user, session } = await locals.validateUser();
	guards.emailValidated(user, session, url);

	const modification = await prisma.appartmentEdit.findUnique({
		where: {
			id: params.modification
		},
		include: {
			appartment: {
				include: {
					owner: true,
					photos: true
				}
			},
			photos: true
		}
	});

	return { modification };
};

export const actions: Actions = {
	async apply({ params, locals, fetch, url }) {
		const { user, session } = await locals.validateUser();
		guards.isAdmin(user, session, url);

		const edit = await prisma.appartmentEdit.findUnique({
			where: {
				id: params.modification
			},
			include: {
				appartment: {
					include: {
						owner: true,
						photos: true,
						nearbyStations: true,
						travelTimeToN7: true
					}
				},
				photos: true
			}
		});

		if (edit === null) return error(404, { message: 'Modification inexistante' });

		const oldAppartment = await prisma.appartment.findUnique({
			where: {
				id: edit.appartment.id
			},
			include: {
				owner: true,
				photos: true
			}
		});

		guards.appartmentExists(oldAppartment);

		const brokenEditPhotos = edit.photos.filter((photo) => !photoFileIsUsable(photo));
		const wouldRemoveAllPhotos =
			edit.photos.length === 0 &&
			oldAppartment.photos.some((photo) => photoFileIsUsable(photo));
		if (brokenEditPhotos.length > 0 || wouldRemoveAllPhotos) {
			throw error(409, {
				message:
					"Les photos de cette modification sont manquantes ou corrompues : elle ne peut pas être appliquée. Supprimez-la et demandez à l'auteur de la refaire."
			});
		}

		const newAppartment = await prisma.appartment.update({
			where: {
				id: edit.appartment.id
			},
			data: {
				address: edit.address,
				approved: undefined,
				archived: undefined,
				availableAt: edit.availableAt,
				charges: edit.charges,
				createdAt: undefined,
				deposit: edit.deposit,
				description: edit.description,
				hasFurniture: edit.hasFurniture,
				hasParking: edit.hasParking,
				hasBicycleParking: edit.hasBicycleParking,
				hasFiberInternet: edit.hasFiberInternet,
				hasElevator: edit.hasElevator,
				history: undefined,
				id: undefined,
				kind: edit.kind,
				latitude: edit.latitude,
				longitude: edit.longitude,
				nearbyStations: {
					deleteMany: {},
					createMany: {
						data:
							edit.latitude && edit.longitude
								? await tisseo.nearbyStations(edit, fetch)
								: []
					}
				},
				owner: undefined,
				ownerId: undefined,
				rent: edit.rent,
				reports: undefined,
				roomsCount: edit.roomsCount,
				surface: edit.surface,
				photos: {
					deleteMany: {},
					createMany: {
						data: edit.photos.map((photo) => ({
							contentType: photo.contentType,
							filename: photo.filename,
							position: photo.position,
							hash: photo.hash
						}))
					}
				},
				travelTimeToN7: {
					update: {
						byBike:
							edit.latitude && edit.longitude
								? Math.floor(
										await openRouteService.travelTime('bike', edit, ENSEEIHT)
								  )
								: null,
						byFoot:
							edit.latitude && edit.longitude
								? Math.floor(
										await openRouteService.travelTime('foot', edit, ENSEEIHT)
								  )
								: null,
						byPublicTransport: null // TODO
					}
				}
			},
			include: {
				photos: true,
				likes: {
					include: {
						by: true
					}
				}
			}
		});

		const copyFailed = await copyPhotos(newAppartment.photos, edit.photos);
		if (copyFailed.length > 0) {
			await log.error(
				'approve_appartment_edit',
				user,
				`${copyFailed.length} photo(s) could not be copied`,
				copyFailed.map((p) => p.id)
			);
			await prisma.photo.deleteMany({ where: { id: { in: copyFailed.map((p) => p.id) } } });
		} else {
			await deletePhotosFromDisk(edit.appartment.photos);
		}

		await prisma.appartmentEdit.update({
			where: { id: edit.id },
			data: {
				applied: true,
				appliedAt: new Date()
			}
		});

		await log.info('approve_appartment_edit', user, { newAppartment, edit });

		await sendMail({
			to: newAppartment.likes.map((like) => like.by),
			subject: `Une annonce vous intéréssant a été modifiée`,
			template: 'liked-appartment-was-edited',
			data: {
				appartmentTitle: appartmentTitle(oldAppartment),
				diff: undefined,
				edits: (Object.keys(EDITABLE_FIELDS) as (keyof typeof EDITABLE_FIELDS)[])
					.filter((f) => appartmentDiff.modified(f, oldAppartment, edit))
					.map((f) => ({
						diff: appartmentDiff.modification(f, oldAppartment, edit),
						label: EDITABLE_FIELDS[f]
					})),
				label: undefined,
				number: newAppartment.number
			}
		});

		await sendMail({
			to: oldAppartment.owner,
			subject: `Votre modification a été approuvée`,
			template: 'your-edit-was-approved',
			data: {
				diff: undefined,
				edits: (Object.keys(EDITABLE_FIELDS) as (keyof typeof EDITABLE_FIELDS)[])
					.filter((f) => appartmentDiff.modified(f, oldAppartment, edit))
					.map((f) => ({
						diff: appartmentDiff.modification(f, oldAppartment, edit),
						label: EDITABLE_FIELDS[f]
					})),
				label: undefined,
				number: newAppartment.number,
				modificationId: edit.id
			}
		});

		throw redirect(302, `/appartements/${newAppartment.id}`);
	},

	async delete({ params, locals, url }) {
		const { user, session } = await locals.validateUser();
		guards.emailValidated(user, session, url);
		const modification = await prisma.appartmentEdit.findUnique({
			where: {
				id: params.modification
			},
			include: {
				appartment: {
					include: {
						owner: true
					}
				},
				photos: true
			}
		});
		if (modification === null) return error(404, { message: 'Modification inexistante' });
		if (!(user.admin || user.id === modification.appartment.ownerId))
			return error(403, { message: "Vous n'êtes ni propriétaire, ni administrateur" });

		await deletePhotosFromDisk(modification.photos);
		await prisma.appartmentEdit.delete({
			where: {
				id: params.modification
			}
		});

		throw redirect(302, `/appartements/${modification.appartment.id}`);
	}
};
