import { Request, Response, NextFunction } from 'express';

/**
 * Global error handling middleware.
 * Must be registered LAST in the Express middleware chain.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: Error, req: Request, res: Response, next: NextFunction): void {
  // Never log full error objects that might contain credentials
  console.error(`[Error] ${req.method} ${req.path} — ${err.name}: ${err.message}`);

  if (err.name === 'ZodError') {
    res.status(400).json({ error: 'Validation error', message: err.message });
    return;
  }

  if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  // Services signal expected client errors via `statusCode` (400/403/404/409…); surface their message.
  const statusCode = (err as Error & { statusCode?: number }).statusCode;
  if (statusCode && statusCode >= 400 && statusCode < 500) {
    res.status(statusCode).json({ error: err.message });
    return;
  }

  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? err.message : 'An unexpected error occurred.',
  });
}

/**
 * 404 catch-all for /api/v1/* routes.
 */
export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: 'Endpoint not found',
    path: req.originalUrl,
  });
}
