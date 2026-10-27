// Vercel's entrypoint. Vercel takes the first of app, index, server, src/app, src/index, src/server it finds, so without
// this file it would pick src/index.ts (the search index) and the server would never start.
import './src/server.ts';
