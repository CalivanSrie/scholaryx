'use strict';

const { HttpError } = require('../lib/http');
const geo = require('../lib/geo');

const MAX_AGE = 86400;

function register(route) {
  function send(req, res, items) {
    const etag = `"geo-${geo.version()}"`;
    const headers = { 'Cache-Control': `private, max-age=${MAX_AGE}`, ETag: etag, Vary: 'Cookie' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const body = JSON.stringify({ version: geo.version(), items });
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  }

  route('GET', '/api/geo/th/provinces', async ({ req, res }) => {
    send(req, res, geo.provinces().map(geo.publicName));
  }, { feature: 'studentRecords' });

  route('GET', '/api/geo/th/provinces/:id/districts', async ({ req, res, params }) => {
    const list = geo.districtsOf(params.id);
    if (!list) throw new HttpError(404, 'not_found');
    send(req, res, list.map(geo.publicName));
  }, { feature: 'studentRecords' });

  route('GET', '/api/geo/th/districts/:id/subdistricts', async ({ req, res, params }) => {
    const list = geo.subdistrictsOf(params.id);
    if (!list) throw new HttpError(404, 'not_found');
    send(req, res, list.map(geo.publicSub));
  }, { feature: 'studentRecords' });
}

module.exports = { register };
