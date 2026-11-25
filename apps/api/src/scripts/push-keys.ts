import { generateVapidKeys } from "../modules/notifications/push";

// `pnpm --filter @veya/api push:keys` — prints a VAPID key pair for .env. Keep the private key secret.
const k = generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}`);
