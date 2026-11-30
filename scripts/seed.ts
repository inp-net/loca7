import { PrismaClient } from '@prisma/client';
import lucia from 'lucia-auth';
import luciaPrismaAdapter from '@lucia-auth/adapter-prisma';

// Local development only
const PASSWORD = 'password1234';

const prisma = new PrismaClient();
const auth = lucia({ adapter: luciaPrismaAdapter(prisma), env: 'DEV' });

async function ensureUser(email: string, firstName: string, isAdmin = false) {
	const existing = await prisma.user.findUnique({ where: { email } });
	if (existing) return existing;

	await auth.createUser({
		key: { providerId: 'email', providerUserId: email, password: PASSWORD },
		attributes: {
			email,
			firstName,
			lastName: 'Test',
			phone: '',
			emailIsValidated: true,
			admin: isAdmin,
			god: isAdmin,
			agencyName: '',
			agencyWebsite: ''
		}
	});
	return prisma.user.findUniqueOrThrow({ where: { email } });
}

async function main() {
	await ensureUser('admin@example.com', 'Admin', true);
	const owner = await ensureUser('owner@example.com', 'Owner');

	if (await prisma.appartment.count({ where: { ownerId: owner.id } })) return;

	const samples = [
		{ kind: 'studio', rent: 480, surface: 22, roomsCount: 0, approved: true },
		{ kind: 't2', rent: 650, surface: 42, roomsCount: 1, approved: true },
		{ kind: 'colocation', rent: 420, surface: 80, roomsCount: 3, approved: false }
	] as const;

	for (const [i, sample] of samples.entries()) {
		await prisma.appartment.create({
			data: {
				...sample,
				address: `${i + 1} rue de Metz, 31000 Toulouse`,
				description: '<p>Fake listing for local development.</p>',
				availableAt: new Date(),
				latitude: 1.4442,
				longitude: 43.6047,
				owner: { connect: { id: owner.id } },
				travelTimeToN7: { create: {} }
			}
		});
	}
}

main()
	.then(() => console.log('Seed done'))
	.catch((error) => {
		console.error(error);
		process.exitCode = 1;
	})
	.finally(() => prisma.$disconnect());