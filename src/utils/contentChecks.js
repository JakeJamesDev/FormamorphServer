const { rulesFor } = require('../config/kinds');
const { appVersionOf } = require('./appVersion');
const { isBundledWorld, BUNDLED_WORLD_ERROR, isDefaultAvatar, DEFAULT_AVATAR_ERROR } = require('./bundledFingerprint');
const { formatOf } = require('./contentFormat');
const { contentSizeError } = require('./contentSize');
const { linkedImageRefusal } = require('./linkedImages');
const { modelList } = require('./modelList');
const { readVrmLicenseMeta, licenseGate, normalizeVrmLicense } = require('./vrmLicenseGate');

/**
 * Read a prompt's models, as an error string or the cleaned list.
 *
 * A kind that has no models ignores the field. On an update an absent field keeps the stored list, which
 * already holds at least one.
 *
 * @returns {{models?: string[], error?: string}} Undefined `models` when there is nothing to write
 */
function modelsField(value, rules, required) {
  if (!rules.requiresModels) return {};
  if (value === undefined && !required) return {};

  const { models, error } = modelList(value ?? []);
  if (error) return { error };
  if (models.length === 0) return { error: `A ${rules.label.toLowerCase()} must name at least one model it works with` };
  return { models };
}

/**
 * Read an Avatar's file once (it runs to tens of megabytes) for the default Avatar check, the gate and the terms.
 * The client-sent `contentData.license` is never trusted: verdict and terms come from the file's own bytes.
 *
 * @returns {{error?: Object, license?: Object}} A refusal to return, or the license to store
 */
function readModelContent(contentData) {
  const dataUrl = contentData.vrm;
  const match = typeof dataUrl === 'string' && dataUrl.match(/^data:[^;,]*;base64,(.+)$/);
  if (!match) return { error: { error: 'Avatar content must include a vrm data URL' } };

  const bytes = Buffer.from(match[1], 'base64');
  if (isDefaultAvatar(bytes)) return { error: { error: DEFAULT_AVATAR_ERROR } };

  const meta = readVrmLicenseMeta(bytes);
  const { allowed, failedRequirements } = licenseGate(meta);
  if (!allowed) {
    return { error: { error: 'That Avatar does not have a Permissive License', failedRequirements } };
  }

  return { license: normalizeVrmLicense(meta) };
}

// The World overview inside the content wins, then the one beside it, then the request's own tags.
const tagsOf = (contentData, worldOverview, tags) =>
  [contentData?.worldOverview?.tags, worldOverview?.tags, tags].find((value) => value !== undefined);

const refused = (body) => ({ refusal: { status: 400, body: { success: false, ...body } } });

/**
 * Check a listing's content, and derive what the row stores from it. Publish, update and the Mascot script
 * use this.
 *
 * @param {Object} input
 * @param {Object} [input.contentData] - The content; an update may send none, which skips its checks
 * @param {string} input.kind - The listing's kind
 * @param {boolean} input.supporterOnly - Whether the listing is Supporter-only
 * @param {*} [input.models] - The request's models
 * @param {Object} [input.worldOverview] - The request's World overview
 * @param {*} [input.tags] - The request's tags
 * @param {boolean} input.publishing - Whether this is a publish, which requires models
 * @returns {Object} `{ refusal: { status, body } }`, or `{ fields }` with `tags`, `models`, `modelLicense`
 *   (the column's JSON), `appVersion` and `format`; each is undefined when there is nothing to write
 */
function checkContent({ contentData, kind, supporterOnly, models, worldOverview, tags, publishing }) {
  const rules = rulesFor(kind);

  // Size is capped per kind: a world may legitimately carry 100MB of base64 art, a lorebook may not.
  const tooLarge = contentSizeError(contentData, rules);
  if (tooLarge) return refused({ error: tooLarge });

  const named = modelsField(models, rules, publishing);
  if (named.error) return refused({ error: named.error });

  const fields = { tags: tagsOf(contentData, worldOverview, tags), models: named.models };
  if (!contentData) return { fields };

  // After the size cap, so the one pass over the content is over bounded content.
  if (kind === 'world' && isBundledWorld(contentData)) return refused({ error: BUNDLED_WORLD_ERROR });

  const linkedImages = supporterOnly && kind === 'world' ? linkedImageRefusal(contentData) : null;
  if (linkedImages) return refused(linkedImages);

  if (kind === 'model') {
    const { error, license } = readModelContent(contentData);
    if (error) return refused(error);
    fields.modelLicense = JSON.stringify(license);
  }

  if (rules.stampsAppVersion) fields.appVersion = appVersionOf(contentData);
  fields.format = formatOf(kind, contentData);
  return { fields };
}

module.exports = { checkContent };
