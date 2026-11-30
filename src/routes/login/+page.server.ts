import { auth } from '$lib/server/lucia';
import { error, redirect, type Actions } from '@sveltejs/kit';
import { LuciaError } from 'lucia-auth';
import type { PageServerLoad } from './$types';
import { log } from '$lib/server/logging';
import { env as secrets } from '$env/dynamic/private';
import { env } from '$env/dynamic/public';

export const load: PageServerLoad = async ({ locals }) => {
	const { user, session } = await locals.validateUser();

	if (user && !user.emailIsValidated) {
		throw redirect(302, '/validate-email');
	}

	if (session) {
		throw redirect(302, '/');
	}
};

export const actions: Actions = {
	manual: async ({ request, locals, url }) => {
		const { email, password } = Object.fromEntries(await request.formData()) as Record<
			string,
			string
		>;

		try {
			const key = await auth.validateKeyPassword('email', email, password);
			const session = await auth.createSession(key.userId);
			locals.setSession(session);
		} catch (err) {
			console.error(err);
			if (!(err instanceof LuciaError)) {
				throw error(500);
			}
			switch (err.message) {
				case 'AUTH_INVALID_PASSWORD':
				case 'AUTH_OUTDATED_PASSWORD':
				case 'AUTH_INVALID_USER_ID':
				case 'AUTH_INVALID_KEY_ID':
					// Never log the password
					await log.error('login', email, `invalid credentials (lucia says ${err.message})`, {
						tried: { email }
					});
					throw redirect(
						302,
						`/login${url.search}#invalid-${
							err.message === 'AUTH_INVALID_PASSWORD' ? 'password' : 'email'
						}`
					);

				default:
					await log.fatal('login', email, `unknown error (lucia says ${err.message}) `);
					throw error(400, { message: 'Connexion impossible.' });
			}
		}

		await log.info('login', email, 'success');
		const target = new URL(url.searchParams.get('go') ?? '/', url.origin);
		throw redirect(302, target.origin === url.origin ? target.href : '/');
	},

	async oauth({ request }) {
		const data = await request.formData();
		const accessToken = data.get('accessToken');

		if (accessToken) {
			throw redirect(
				302,
				'/login/callback/done?' + new URLSearchParams({ access_token: accessToken.toString() })
			);
		}

		const { OAUTH_AUTHORIZATION_URL, OAUTH_SCOPES } = secrets;
		const clientId = env.PUBLIC_OAUTH_CLIENT_ID;

		if (!OAUTH_AUTHORIZATION_URL || !OAUTH_SCOPES || !clientId) {
			console.error(
				'Incomplete OAuth configuration: check OAUTH_AUTHORIZATION_URL, OAUTH_SCOPES and PUBLIC_OAUTH_CLIENT_ID'
			);
			throw error(500, { message: 'Connexion impossible.' });
		}

		const params = new URLSearchParams({
			response_type: 'code',
			client_id: clientId,
			// The OAuth 2.0 standard name is "scope": check what your provider expects
			scopes: OAUTH_SCOPES.trim().split(/\s+/).join(' '),
			redirect_uri: new URL('/login/callback', request.url).toString(),
			state: data.get('csrfToken')?.toString() ?? ''
		});

		throw redirect(302, `${OAUTH_AUTHORIZATION_URL}?${params}`);
	}
};