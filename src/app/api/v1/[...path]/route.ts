import { notFound } from '@/lib/errors';
import { withErrorHandling } from '@/lib/http';

export const dynamic = 'force-dynamic';

/**
 * Catch-all for unknown /api/v1/* paths, so API clients get the standard JSON error
 * shape instead of Next's HTML 404 page. Real routes always take precedence.
 */
const handler = withErrorHandling(() => {
  throw notFound('Endpoint');
});

export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
