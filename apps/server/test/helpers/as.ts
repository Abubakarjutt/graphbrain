import type { TransactionSql } from 'postgres'
import { asOwnerFor, asUser } from '../../src/db'
import { sql } from './db'

type Work<T> = (tx: TransactionSql) => Promise<T>

/** `asOwnerFor` and `asUser` on the test database. */
export const withClaims = <T>(userId: string, fn: Work<T>) => asOwnerFor(sql, userId, fn)
export const as = <T>(userId: string, fn: Work<T>) => asUser(sql, userId, fn)
