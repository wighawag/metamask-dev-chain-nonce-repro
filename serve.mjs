// Serves index.html on http://127.0.0.1:$PORT (default 3000). No dependencies.
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';

const port = Number(process.env.PORT || 3000);
const page = readFileSync(new URL('./index.html', import.meta.url));
createServer((req, res) => {
	res.writeHead(200, {'content-type': 'text/html'});
	res.end(page);
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));
