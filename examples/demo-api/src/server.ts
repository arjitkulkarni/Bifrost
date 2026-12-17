/**
 * Process entry point: connects to MongoDB, then starts the HTTP server.
 * Configuration comes only from the environment (MONGODB_URI is required, PORT is optional)
 * so the same build runs locally, in previews and in production.
 */
import mongoose from 'mongoose';
import { createApp } from './app.ts';

const mongoUri = process.env.MONGODB_URI;
if (!mongoUri) {
  console.error('MONGODB_URI is required');
  process.exit(1);
}

const port = Number(process.env.PORT ?? 3000);

await mongoose.connect(mongoUri);
const server = createApp().listen(port, () => {
  console.log(`Acme Accounts API listening on http://localhost:${port}`);
});

const shutdown = () => {
  server.close(() => {
    void mongoose.disconnect().finally(() => process.exit(0));
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
