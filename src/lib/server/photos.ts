import { rmSync, copyFileSync, mkdirSync, renameSync, statSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { error } from '@sveltejs/kit';
import type { Photo } from '@prisma/client';
import sharp from 'sharp';
import { photoURL } from '$lib/photos';
import { publicPath } from './utils';
import { log } from './logging';
import { MAX_PHOTO_SIZE_BYTES } from '$lib/constants';

sharp.cache(false);
sharp.concurrency(1);

export type WriteResult = {
	written: Photo[];
	skipped: Photo[];
	failed: Photo[];
};

export function assertPhotosWithinSizeLimit(files: File[]) {
	for (const file of files) {
		if (file.size > MAX_PHOTO_SIZE_BYTES) {
			throw error(400, {
				message: `Les photos doivent faire moins de ${MAX_PHOTO_SIZE_BYTES * 1e-6} Mo`
			});
		}
	}
}

function atomically(destination: string, write: (tmp: string) => void) {
	const tmp = `${destination}.tmp`;
	mkdirSync(dirname(destination), { recursive: true });
	try {
		write(tmp);
		renameSync(tmp, destination);
	} catch (err) {
		rmSync(tmp, { force: true });
		throw err;
	}
}

export async function writePhotosToDisk(photos: Photo[], files: File[]): Promise<WriteResult> {
	assertPhotosWithinSizeLimit(files);
	const result: WriteResult = { written: [], skipped: [], failed: [] };
	await log.trace('submit_appartment', null, `Writing ${photos.length} photos to disk`);
	for (const photo of photos) {
		const file = files.find((file) => file.name === photo.filename);
		if (!file) {
			await log.warn(
				'submit_appartment',
				null,
				`Couldn't find file ${photo.filename} in files ${JSON.stringify(files.map(({ name }) => name))}`
			);
			result.skipped.push(photo);
			continue;
		}

		const buffer = Buffer.from(await file.arrayBuffer());
		if (buffer.length === 0) {
			await log.warn(
				'submit_appartment',
				null,
				`While writing photo ${photo.filename}: buffer is empty`
			);
			result.skipped.push(photo);
			continue;
		}

		try {
			await compressPhoto(buffer, publicPath(photoURL(photo)));
			result.written.push(photo);
		} catch (err) {
			await log.error(
				'submit_appartment',
				null,
				`While compressing photo ${photo.filename}: ${err}`
			);
			result.failed.push(photo);
		}
	}

	await log.trace('submit_appartment', null, 'Photos done', {
		written: result.written.length,
		skipped: result.skipped.length,
		failed: result.failed.length
	});
	return result;
}

export function photoFileIsUsable(photo: Photo): boolean {
	try {
		return statSync(publicPath(photoURL(photo))).size > 0;
	} catch {
		return false;
	}
}

export async function copyPhotos(to: Photo[], from: Photo[]): Promise<Photo[]> {
	const failed: Photo[] = [];
	for (const photo of to) {
		const source = from.find((p) => p.filename === photo.filename);
		if (!source) continue;
		try {
			if (!photoFileIsUsable(source)) throw new Error('source photo is missing or empty');
			const sourcePath = publicPath(photoURL(source));
			atomically(publicPath(photoURL(photo)), (tmp) => copyFileSync(sourcePath, tmp));
		} catch (err) {
			await log.warn('misc', null, `While copying photo ${source.id} to ${photo.id}: ${err}`);
			failed.push(photo);
		}
	}
	return failed;
}

export async function compressPhoto(buf: Buffer, destination: string) {
	const output = await sharp(buf, { failOn: 'none' })
		.resize({
			width: 1000,
			withoutEnlargement: true
		})
		.jpeg({
			quality: 80
		})
		.toBuffer();
	if (output.length === 0) throw new Error('compression produced an empty image');
	atomically(destination, (tmp) => writeFileSync(tmp, output));
}

export async function deletePhotosFromDisk(photos: Photo[]) {
	for (const photo of photos) {
		try {
			rmSync(publicPath(photoURL(photo)));
		} catch (error) {
			if (error?.code !== 'ENOENT') {
				throw error;
			}
		}
	}
}
