/**
 * Credentials without a prefix of their own. They are recognised by the name they are assigned to,
 * or by a mark in the middle.
 */

export interface NamedRule {
  id: string;
  label: string;
  /** The first group is the value. */
  pattern: RegExp;
}

export const NAMED_RULES: readonly NamedRule[] = [
  {
    id: 'telegram-token',
    label: 'Telegram bot token',
    pattern: /(?<![\w:.-])\d{8,10}:(A[\w-]{34})(?![\w-])/g,
  },
  {
    id: 'aws-secret-key',
    label: 'AWS secret access key',
    pattern:
      /(?:secret_?access_?key|aws_?secret(?:_?key)?)["']?(?:\s{0,5}(?::|=>?|,)\s{0,5}|\s{1,5})["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/gi,
  },
  {
    // Storage accounts, Cosmos DB, Service Bus and Event Hubs.
    id: 'azure-account-key',
    label: 'Azure account key',
    pattern: /\b(?:Account|SharedAccess)Key=([A-Za-z0-9+/]{43}=|[A-Za-z0-9+/]{86}==)/g,
  },
  {
    id: 'azure-client-secret',
    label: 'Azure client secret',
    pattern: /(?<![\w~.-])([\w~.-]{3}\dQ~[\w~.-]{31,34})(?![\w~.-])/g,
  },
  {
    id: 'npm-registry-login',
    label: 'login of an npm registry',
    pattern:
      /(?:(?:^|:)_(?:authToken|password|auth)\s{0,3}=|\bnpmAuth(?:Token|Ident):)\s{0,3}["']?([^\s"'$<{]{8,400})/gm,
  },
];
