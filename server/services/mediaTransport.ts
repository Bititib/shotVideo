import { AsyncLocalStorage } from 'node:async_hooks';

// Scope only the file GETs. Generation, status queries and other concurrent jobs
// continue to use their own channel protocol and original transport.
export const edgeTransport = new AsyncLocalStorage<typeof fetch>();
export const mediaFetch:typeof fetch = (input,init) => (edgeTransport.getStore() ?? fetch)(input,init);
