import { Prisma } from '@prisma/client';

/** A write that broke a unique index: a row with that key is already there. */
export function isUniqueViolation(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
