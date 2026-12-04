/**
 * How many publish and update attempts one account gets per window. Each route has its own budget.
 *
 * Each attempt can cost a 120 MB parse and write up to 105 MB before review, so the budget counts every
 * attempt, refused ones included. The busiest real author-hour held 12 new listings.
 *
 * Its own module so the route and the tests name one number.
 */

const PUBLISH_WINDOW_MS = 60 * 60 * 1000;
const PUBLISH_LIMIT = 30;

// An update can cost the same parse and write as a publish.
const UPDATE_WINDOW_MS = 60 * 60 * 1000;
const UPDATE_LIMIT = 30;

// The largest body the publish and update parser accepts. A request that declares no length counts as this.
const LARGE_BODY_BYTES = 120 * 1024 * 1024;

// How much one account can hold in review: its Pending listings and Pending updates together.
const REVIEW_CAP_MB = 500;
const REVIEW_CAP_BYTES = REVIEW_CAP_MB * 1024 * 1024;

module.exports = {
  PUBLISH_WINDOW_MS,
  PUBLISH_LIMIT,
  UPDATE_WINDOW_MS,
  UPDATE_LIMIT,
  LARGE_BODY_BYTES,
  REVIEW_CAP_MB,
  REVIEW_CAP_BYTES
};
