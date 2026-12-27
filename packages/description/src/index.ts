export { changeOf, Copies, keepFormatting, type UndoStep } from './copies'
export { agedRow, asSeen, compact, deviceRow, encodeDoc, everTyped, historyRow, lostText, snapshotOf, type LostText } from './history'
export {
  kindsOf,
  KINDS,
  LINE,
  lineAttributes,
  loadDescription,
  MAX_INDENT,
  plainText,
  textOf,
  type LineAttributes,
  type LineKind,
} from './lines'
export { clientsIn, Incoming, MOST_COPIES, type Fit, type StoredRow } from './incoming'
export { isLineEnd, isMention, mentionsIn, mentionsOf, mentionText, type LineEnd, type Mention } from './objects'
export { decodeRow, encodeRow } from './rows'
