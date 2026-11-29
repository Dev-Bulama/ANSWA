/** Print the current 2FA code for a seeded staff account: npm run totp -- admin|support */
import { env } from '../src/config/env.js';
import { demoTotpSecret } from '../src/db/seeds/demo.js';
import { totp } from '../src/lib/totp.js';

const label = process.argv[2] ?? 'admin';
console.log(totp(demoTotpSecret(label, env.SEED_ADMIN_PASSWORD)));
