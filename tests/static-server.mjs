// Tiny dependency-free static file server for the Comet repository.
// Used by tests/run-browser-check.mjs and available via `npm run serve`.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.wav': 'audio/wav',
	'.ogg': 'audio/ogg',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.ico': 'image/x-icon',
	'.md': 'text/markdown; charset=utf-8'
};

export function start_static_server(root = REPO_ROOT, port = 0) {
	const server = http.createServer((request, response) => {
		try {
			const url_path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
			const safe_path = path
				.normalize(url_path)
				.replace(/^(\.\.[/\\])+/, '')
				.replace(/^[/\\]+/, '');
			let file_path = path.join(root, safe_path);
			if (!file_path.startsWith(root)) {
				response.writeHead(403);
				response.end('Forbidden');
				return;
			}
			if (url_path.endsWith('/') || url_path === '') {
				file_path = path.join(root, 'index.html');
			}
			fs.readFile(file_path, (error, data) => {
				if (error) {
					response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
					response.end(`Not found: ${url_path}`);
					return;
				}
				const ext = path.extname(file_path).toLowerCase();
				response.writeHead(200, {
					'Content-Type': MIME[ext] || 'application/octet-stream',
					'Cache-Control': 'no-store'
				});
				response.end(data);
			});
		} catch (error) {
			response.writeHead(500);
			response.end(String(error));
		}
	});

	return new Promise((resolve, reject) => {
		server.on('error', reject);
		server.listen(port, '127.0.0.1', () => resolve(server));
	});
}

export function server_url(server, pathname = '/') {
	const address = server.address();
	return `http://127.0.0.1:${address.port}${pathname}`;
}

// CLI: node tests/static-server.mjs [port]
if (import.meta.url === process.argv[1] || process.argv[1]?.endsWith('static-server.mjs')) {
	const port = Number(process.argv[2] || 8080);
	start_static_server(REPO_ROOT, port).then((server) => {
		console.log(`Comet static server listening at ${server_url(server, '/index.html')}`);
		const shutdown = () => {
			server.close(() => process.exit(0));
		};
		process.on('SIGINT', shutdown);
		process.on('SIGTERM', shutdown);
	});
}
