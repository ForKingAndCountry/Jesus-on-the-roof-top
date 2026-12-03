import { config as loadEnv } from 'dotenv';

// Lets database integration tests find DATABASE_URL in .env.local. Unit tests don't need it;
// integration tests skip themselves when it is missing (e.g. in CI).
loadEnv({ path: ['.env.local', '.env'], quiet: true });
