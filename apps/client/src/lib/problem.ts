import { ApiError, isUnreachable, UnreachableError } from '../data/api'
import { FileError } from '../data/files'
import {
  AccountUnreadableError,
  AuthError,
  LinkError,
  OtherAccountError,
  SignInNeededError,
} from '../data/session'
import { KeychainError } from './desktop'
import { PictureError } from './picture'

/** By Supabase Auth's error codes. Its own messages are not written for the people here. */
const AUTH: Record<string, string> = {
  invalid_credentials: 'The email address or password is not right.',
  email_not_confirmed: 'Open the link we emailed you to confirm your address first.',
  user_already_exists: 'There is already an account with this email address. Sign in instead.',
  email_exists: 'There is already an account with this email address. Sign in instead.',
  weak_password: 'This password is too easy to guess. Use a longer one.',
  email_address_invalid: 'This email address cannot be used.',
  validation_failed: 'Check the email address and try again.',
  signup_disabled: 'New accounts cannot be created right now.',
  user_banned: 'This account is blocked.',
}

/** What to tell the person. */
export function problemText(error: unknown): string {
  if (isUnreachable(error)) return new UnreachableError().message
  if (error instanceof AuthError) {
    if (error.status === 429) return 'That was too many attempts. Wait a few minutes and try again.'
    return AUTH[error.code ?? ''] ?? 'That did not work. Try again in a moment.'
  }
  if (error instanceof AccountUnreadableError) {
    return 'That did not repair the sign-in on this device. You can remove its data and start again.'
  }
  if (
    error instanceof ApiError ||
    error instanceof FileError ||
    error instanceof LinkError ||
    error instanceof OtherAccountError ||
    error instanceof SignInNeededError ||
    error instanceof KeychainError ||
    error instanceof PictureError
  ) {
    return error.message
  }
  console.error(error)
  return 'Something went wrong. Try again.'
}
