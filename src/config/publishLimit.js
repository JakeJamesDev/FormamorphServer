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

module.exports = { PUBLISH_WINDOW_MS, PUBLISH_LIMIT, UPDATE_WINDOW_MS, UPDATE_LIMIT };
