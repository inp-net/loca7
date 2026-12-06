import { publicPath } from '$lib/server/utils';
import fs from 'fs';
import type { RequestHandler } from '../$types';
import path from 'path';
import { error } from '@sveltejs/kit';

export const GET: RequestHandler = async ({ params }) => {
	const base = path.resolve(publicPath('photos'));
	const file = path.resolve(base, params.path);
	if (!file.startsWith(base + path.sep)) throw error(404, 'Not found');

	let data: Buffer;
	try {
		data = await fs.promises.readFile(file);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw error(404, 'Not found');
		throw err;
	}
	if (data.length === 0) throw error(404, 'Not found');

	return new Response(data, {
		headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=3600' }
	});
};
