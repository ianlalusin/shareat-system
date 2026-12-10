/**
 * Prints a fresh key pair for sealed offline face punches (T-659 S4). Put the PRIVATE line in the server environment as FACE_SEAL_PRIVATE_KEY
 * (`/srv/shareat-shared/.env.local`); the public half is derived from it and served to tablets, so there is nothing else to configure. Never commit either line.
 */
import { generateSealKeyPair } from '@shareat/core/face-seal';

generateSealKeyPair().then(({ privateKeyPkcs8 }) => {
  console.log(`FACE_SEAL_PRIVATE_KEY=${privateKeyPkcs8}`);
  console.log('# Put the line above in the server environment only. Rotating it strands any sealed punch still waiting in a Firestore inbox document.');
});
