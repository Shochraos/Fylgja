import { fileURLToPath } from 'node:url';
import { openApiFileText, openApiFileUrl } from '../src/http/openapi-file';

await Bun.write(fileURLToPath(openApiFileUrl), await openApiFileText());
