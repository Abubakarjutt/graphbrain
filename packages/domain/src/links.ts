/**
 * Rows that connect two things have the id UUIDv5(this, `<to>:<what>`), without the dashes here. The app
 * makes it, and the server finds a row by it that was stored with another id. It must never change.
 */
export const LINK_NAMESPACE = '0d6449aa711d5c0e914b40798714b23a'
