'use strict';

const { getOnlinePlugins } = require('../catalog.js');

const PUBLISHERS = Object.freeze(['LiAzi-1']);

const KNOWN_REPOSITORIES = Object.freeze(
  getOnlinePlugins().map((plugin) => plugin.repository).filter(Boolean),
);

function normalizeUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function repositoryOwner(value) {
  const match = /^https:\/\/github\.com\/([^/]+)\/[^/]+$/.exec(normalizeUrl(value));
  return match ? match[1] : '';
}

function isAllowedRepository(value) {
  const normalized = normalizeUrl(value);
  return KNOWN_REPOSITORIES.some((item) => normalizeUrl(item) === normalized);
}

function isAllowedPublisher(value) {
  return PUBLISHERS.includes(String(value || '').trim());
}

function repositoryForPlugin(id) {
  const plugin = getOnlinePlugins().find((item) => item.id === String(id || '').trim());
  return plugin ? plugin.repository : '';
}

module.exports = {
  PUBLISHERS,
  KNOWN_REPOSITORIES,
  normalizeUrl,
  repositoryOwner,
  isAllowedRepository,
  isAllowedPublisher,
  repositoryForPlugin,
};