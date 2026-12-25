// Makes a copy now. Safe while the server is live. The server also makes one every day by itself.
import { makeBackup } from '../server/backup.ts';

console.log(await makeBackup(process.argv[2]));
