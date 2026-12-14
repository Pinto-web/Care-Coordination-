import { Request, Response, NextFunction } from 'express';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Middleware factory: reject malformed UUID route parameters with 400
 * instead of letting PostgreSQL raise a 22P02 500 error.
 */
export function validateUuidParam(paramName = 'id') {
  return (req: Request, res: Response, next: NextFunction): void => {
    const value = req.params[paramName];
    if (typeof value !== 'string' || !UUID_RE.test(value)) {
      res.status(400).json({ error: `Invalid ${paramName} format. Expected a valid UUID.` });
      return;
    }
    next();
  };
}
