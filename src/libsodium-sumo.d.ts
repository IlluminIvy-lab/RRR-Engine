/**
 * Type shim for libsodium-wrappers-sumo (Slice 2).
 *
 * The profile crypto needs crypto_pwhash (Argon2id), which the standard
 * libsodium-wrappers build does not ship — it exists only in the sumo
 * build. The sumo package publishes no types of its own; its API surface
 * is the standard wrappers surface plus the sumo extras, so it borrows
 * the @types/libsodium-wrappers declarations (which include
 * crypto_pwhash).
 */
declare module 'libsodium-wrappers-sumo' {
  import sodium from 'libsodium-wrappers';
  export default sodium;
}
