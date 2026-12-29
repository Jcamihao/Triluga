import { randomBytes } from 'node:crypto';

// Segredos de teste gerados a cada execução: nenhum valor publicado no
// repositório passa na validação do boot.
process.env.JWT_ACCESS_SECRET = randomBytes(48).toString('base64');
process.env.JWT_REFRESH_SECRET = randomBytes(48).toString('base64');
