const { columnNames } = require('../columns');

/**
 * `signals.network_hash`: the salted hash of the address's network, which is the IPv6 /56 or the IPv4
 * address itself. An address pause covers the network, so stepping within a prefix does not leave it.
 * Null on rows written before this column.
 */
const apply = (database) => {
  if (columnNames(database, 'signals').includes('network_hash')) return false;

  database.exec('ALTER TABLE signals ADD COLUMN network_hash TEXT');

  return true;
};

module.exports = { name: 'signalNetworkHash', apply };
