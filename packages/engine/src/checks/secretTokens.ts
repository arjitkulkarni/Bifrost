/**
 * Credentials that a provider issues in a format of its own. The prefix names the issuer, so these
 * are reported wherever they are, unless the value is visibly made up.
 *
 * Lengths are lower bounds rather than exact ones: providers have lengthened their tokens more than
 * once, and a missed credential is worse than a rule that still fits the next format.
 */

export interface TokenRule {
  id: string;
  /** What was found, as it reads inside a sentence. */
  label: string;
  /** Literal beginnings. They are searched first, which bounds the work of everything after it. */
  starts: readonly string[];
  /** What follows the beginning, tried on a short piece of text. The first group, or all of it, is random. */
  rest: RegExp;
  /** The prefix is also used by ordinary names, so a long block of random characters must follow. */
  isAmbiguous?: true;
}

/** Longer than any token below, including the GitHub tokens that contain a signed JWT. */
export const MAX_TOKEN_LENGTH = 2000;

const HEX_32 = /^[a-fA-F0-9]{32}/;

export const TOKEN_RULES: readonly TokenRule[] = [
  // Cloud providers
  {
    id: 'aws-access-key',
    label: 'AWS access key id',
    starts: ['AKIA', 'ASIA', 'ABIA', 'ACCA'],
    rest: /^[A-Z0-9]{16}/,
  },
  {
    id: 'google-oauth-secret',
    label: 'Google OAuth client secret',
    starts: ['GOCSPX-'],
    rest: /^[\w-]{24,40}/,
  },
  {
    // Refresh tokens do not expire. Node.js programs use them to send mail.
    id: 'google-oauth-token',
    label: 'Google OAuth token',
    starts: ['1//0', 'ya29.'],
    rest: /^[\w-]{40,1200}/,
  },
  { id: 'google-api-key', label: 'Google API key', starts: ['AIza'], rest: /^[\w-]{35}(?![\w-])/ },
  {
    id: 'amazon-bedrock-key',
    label: 'Amazon Bedrock API key',
    starts: ['ABSK'],
    rest: /^[A-Za-z0-9+/]{109,269}={0,2}/,
  },
  {
    id: 'digitalocean-token',
    label: 'DigitalOcean token',
    starts: ['dop_v1_', 'doo_v1_', 'dor_v1_'],
    rest: /^[a-f0-9]{64}/,
  },
  {
    id: 'cloudflare-token',
    label: 'Cloudflare token',
    starts: ['cfk_', 'cfut_', 'cfat_', 'cfoat_'],
    rest: /^[\w-]{40,200}/,
  },
  {
    id: 'vercel-token',
    label: 'Vercel token',
    starts: ['vcp_', 'vci_', 'vca_', 'vcr_', 'vck_'],
    rest: /^[A-Za-z0-9]{24,200}/,
  },
  { id: 'heroku-key', label: 'Heroku API key', starts: ['HRKU-AA'], rest: /^[\w-]{58}/ },
  { id: 'fly-token', label: 'Fly.io token', starts: ['fo1_'], rest: /^[\w-]{43}/ },
  {
    id: 'fly-token',
    label: 'Fly.io token',
    starts: ['fm1a_', 'fm1r_', 'fm2_'],
    rest: /^[A-Za-z0-9+/]{100,1500}={0,3}/,
  },
  {
    id: 'supabase-secret-key',
    label: 'Supabase secret key',
    starts: ['sb_secret_', 'sbp_'],
    rest: /^[\w-]{30,200}/,
  },
  {
    id: 'planetscale-credential',
    label: 'PlanetScale credential',
    starts: ['pscale_tkn_', 'pscale_pw_', 'pscale_oauth_'],
    rest: /^[\w=.-]{32,64}/,
  },
  {
    id: 'vault-token',
    label: 'HashiCorp Vault token',
    starts: ['hvs.', 'hvb.'],
    rest: /^[\w-]{24,400}/,
  },
  {
    // A service token names its configuration first: `dp.st.prd.…`.
    id: 'doppler-token',
    label: 'Doppler token',
    starts: ['dp.ct.', 'dp.pt.', 'dp.st.', 'dp.sa.', 'dp.scim.', 'dp.audit.'],
    rest: /^(?:[a-z0-9_-]{2,35}\.)?([A-Za-z0-9]{40,44})/,
  },

  // Source code, packages and images
  {
    id: 'github-token',
    label: 'GitHub token',
    starts: ['ghp_', 'gho_', 'ghu_', 'ghr_'],
    rest: /^[A-Za-z0-9]{30,255}/,
  },
  {
    // Since 2026 these contain a signed JWT, so they are far longer and use dots and dashes.
    id: 'github-token',
    label: 'GitHub App installation token',
    starts: ['ghs_'],
    rest: /^[\w.-]{30,1800}/,
  },
  {
    id: 'github-token',
    label: 'GitHub fine-grained token',
    starts: ['github_pat_'],
    rest: /^\w{36,255}/,
  },
  {
    id: 'gitlab-token',
    label: 'GitLab token',
    starts: [
      'glpat-',
      'gloas-',
      'gldt-',
      'glrt-',
      'glrtr-',
      'glcbt-',
      'gljsrt-',
      'glptt-',
      'glft-',
      'glimt-',
      'glagent-',
      'glwt-',
      'glsoat-',
      'glffct-',
      'GR1348941',
    ],
    rest: /^[\w.-]{20,400}/,
  },
  {
    id: 'npm-token',
    label: 'npm access token',
    starts: ['npm_'],
    rest: /^[A-Za-z0-9]{30,100}/,
  },
  { id: 'pypi-token', label: 'PyPI token', starts: ['pypi-AgE'], rest: /^[\w-]{50,1000}/ },
  {
    id: 'docker-token',
    label: 'Docker Hub token',
    starts: ['dckr_pat_', 'dckr_oat_'],
    rest: /^[\w-]{24,100}/,
  },

  // Messages and mail
  {
    id: 'slack-token',
    label: 'Slack token',
    starts: ['xoxa-', 'xoxb-', 'xoxc-', 'xoxe-', 'xoxo-', 'xoxp-', 'xoxr-', 'xoxs-', 'xapp-'],
    // The version of the format, the ids of workspace, app or user, or both. Then a random block
    // that has a letter in it.
    rest: /^(?:\d-(?:[A-Z0-9]{6,14}-){0,3}|(?:[A-Z0-9]{6,14}-){1,3})(?=\d{0,40}[A-Za-z])([A-Za-z0-9]{10,200})/,
  },
  {
    id: 'slack-token',
    label: 'Slack workflow token',
    starts: ['xwfp-'],
    rest: /^[\w.-]{20,400}/,
    isAmbiguous: true,
  },
  {
    id: 'slack-webhook',
    label: 'Slack webhook address',
    starts: [
      'hooks.slack.com/services/',
      'hooks.slack.com/workflows/',
      'hooks.slack.com/triggers/',
    ],
    rest: /^[A-Z0-9]+\/(?:[A-Z0-9]+\/)+([A-Za-z0-9]{20,64})/,
  },
  {
    id: 'discord-webhook',
    label: 'Discord webhook address',
    starts: ['discord.com/api/webhooks/', 'discordapp.com/api/webhooks/'],
    rest: /^\d{15,22}\/([\w-]{60,100})/,
  },
  {
    id: 'teams-webhook',
    label: 'Microsoft Teams webhook address',
    starts: ['webhook.office.com/webhookb2/'],
    rest: /^[a-f0-9-]{36}@[a-f0-9-]{36}\/IncomingWebhook\/([a-f0-9]{32})\/[a-f0-9-]{36}/,
  },
  {
    id: 'sendgrid-key',
    label: 'SendGrid API key',
    starts: ['SG.'],
    rest: /^[\w-]{16,32}\.[\w-]{32,64}/,
  },
  {
    id: 'resend-key',
    label: 'Resend API key',
    starts: ['re_'],
    rest: /^[A-Za-z0-9]{8}_[A-Za-z0-9]{24}/,
  },
  {
    id: 'brevo-key',
    label: 'Brevo API key',
    starts: ['xkeysib-', 'xsmtpsib-'],
    rest: /^[a-f0-9]{64}-[A-Za-z0-9]{16}/,
  },

  // Payments and shops
  {
    id: 'stripe-key',
    label: 'Stripe style secret key',
    starts: [
      'sk_live_',
      'sk_test_',
      'sk_prod_',
      'rk_live_',
      'rk_test_',
      'rk_prod_',
      'sk_org_live_',
      'sk_org_test_',
    ],
    rest: /^[A-Za-z0-9]{16,250}/,
  },
  {
    id: 'webhook-secret',
    label: 'webhook signing secret',
    starts: ['whsec_'],
    rest: /^[A-Za-z0-9+/]{24,100}={0,2}/,
  },
  {
    id: 'shopify-token',
    label: 'Shopify token',
    starts: ['shpat_', 'shpca_', 'shppa_', 'shpss_'],
    rest: HEX_32,
  },

  // Language models
  {
    id: 'xai-key',
    label: 'xAI API key',
    starts: ['xai-'],
    rest: /^(?:token-)?([\w-]{32,250})/,
    isAmbiguous: true,
  },
  {
    // Short lower-case parts after the prefix name the kind of key: `proj`, `svcacct`, `admin`.
    id: 'sk-key',
    label: 'API key of a model provider (sk-)',
    starts: ['sk-'],
    rest: /^(?:[a-z][a-z0-9]{0,9}-){0,3}([\w-]{20,400})/,
    isAmbiguous: true,
  },
  {
    id: 'model-provider-key',
    label: 'API key of a model provider',
    starts: ['gsk_', 'pplx-', 'r8_'],
    rest: /^[A-Za-z0-9]{37,60}/,
  },
  {
    id: 'hf-token',
    label: 'token of a model hub (hf_)',
    starts: ['hf_', 'api_org_'],
    rest: /^[A-Za-z0-9]{34,60}/,
  },

  // Tools
  { id: 'linear-key', label: 'Linear API key', starts: ['lin_api_'], rest: /^[A-Za-z0-9]{32,60}/ },
  { id: 'notion-token', label: 'Notion token', starts: ['ntn_'], rest: /^[A-Za-z0-9]{40,60}/ },
  { id: 'figma-token', label: 'Figma token', starts: ['figd_'], rest: /^[\w-]{36,100}/ },
  { id: 'atlassian-token', label: 'Atlassian token', starts: ['ATATT3'], rest: /^[\w=-]{100,400}/ },
  {
    // The first part is readable and names the organization.
    id: 'sentry-token',
    label: 'Sentry organization token',
    starts: ['sntrys_eyJ'],
    rest: /^[A-Za-z0-9+/]{40,600}={0,2}_([A-Za-z0-9+/]{43})/,
  },
  { id: 'sentry-token', label: 'Sentry token', starts: ['sntryu_'], rest: /^[a-f0-9]{64}/ },
  {
    id: 'grafana-token',
    label: 'Grafana token',
    starts: ['glsa_'],
    rest: /^[A-Za-z0-9]{32}_[a-fA-F0-9]{8}/,
  },
  {
    id: 'grafana-token',
    label: 'Grafana Cloud token',
    starts: ['glc_'],
    rest: /^[A-Za-z0-9+/]{32,400}={0,3}/,
  },
  {
    id: 'postman-key',
    label: 'Postman API key',
    starts: ['PMAK-'],
    rest: /^[a-f0-9]{24}-[a-f0-9]{34}/,
  },
  {
    id: 'airtable-token',
    label: 'Airtable token',
    starts: ['pat'],
    rest: /^[A-Za-z0-9]{14}\.[a-f0-9]{64}/,
  },
  { id: 'databricks-token', label: 'Databricks token', starts: ['dapi'], rest: HEX_32 },
  { id: 'pulumi-token', label: 'Pulumi token', starts: ['pul-'], rest: /^[a-f0-9]{40}/ },
  { id: 'bifrost-api-key', label: 'Bifröst API key', starts: ['bfk_'], rest: /^[\w-]{32,80}/ },
];
