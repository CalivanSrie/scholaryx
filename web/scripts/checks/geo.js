'use strict';

const assert = require('node:assert/strict');
const geo = require('../../server/lib/geo');

async function geoChecks({ check, call, signIn, signOut }) {
  await check('geo: the data has 77 provinces, about 930 districts and about 7,400 subdistricts, every child has an existing parent', async () => {
    const n = geo.counts();
    assert.equal(n.provinces, 77);
    assert.ok(n.districts >= 900 && n.districts <= 1000, `districts ${n.districts}`);
    assert.ok(n.subdistricts >= 7000 && n.subdistricts <= 8000, `subdistricts ${n.subdistricts}`);
    let districts = 0;
    let subdistricts = 0;
    for (const p of geo.provinces()) {
      assert.ok(p.th && p.en, `province ${p.id}`);
      for (const d of geo.districtsOf(p.id)) {
        districts += 1;
        assert.equal(geo.district(d.id).provinceId, p.id);
        for (const s of geo.subdistrictsOf(d.id)) {
          subdistricts += 1;
          assert.equal(geo.subdistrict(s.id).districtId, d.id);
          assert.ok(s.th && s.en && s.postcodes.every((c) => /^\d{5}$/.test(c)), `subdistrict ${s.id}`);
        }
      }
    }
    assert.equal(districts, n.districts);
    assert.equal(subdistricts, n.subdistricts);
  });

  await check('geo: lookups by id, name prefix in Thai or English, and postcode', async () => {
    assert.equal(geo.province(1).en, 'Bangkok');
    assert.equal(geo.province('1').th, 'กรุงเทพมหานคร');
    assert.equal(geo.province('x'), null);
    assert.equal(geo.province('99999999'), null);
    assert.equal(geo.districtsOf(99999), null);
    assert.equal(geo.subdistrictsOf('abc'), null);
    assert.ok(geo.search('province', 'chiang').map((p) => p.en).includes('Chiang Mai'));
    assert.ok(geo.search('province', 'เชียง').map((p) => p.en).includes('Chiang Rai'));
    assert.deepEqual(geo.search('province', ''), []);
    assert.deepEqual(geo.search('nothing', 'a'), []);
    assert.ok(geo.search('subdistrict', 'a', 1000).length <= 100);
    const found = geo.byPostcode('10200');
    assert.ok(found.length > 0 && found.every((f) => f.subdistrict.postcodes.includes('10200') && f.province.id === f.district.provinceId));
    assert.deepEqual(geo.byPostcode('1020'), []);
    assert.deepEqual(geo.byPostcode('00000'), []);
  });

  await check('geo http: the lists need sign-in, are cached with a version, and unknown ids answer 404', async () => {
    signOut();
    for (const url of ['/api/geo/th/provinces', '/api/geo/th/provinces/1/districts', '/api/geo/th/districts/1001/subdistricts']) {
      assert.equal((await call('GET', url)).status, 401, url);
    }
    await signIn('64000001', 'scholaryx-demo');
    const list = await call('GET', '/api/geo/th/provinces');
    assert.equal(list.status, 200);
    assert.equal(list.data.items.length, 77);
    assert.deepEqual(Object.keys(list.data.items[0]).sort(), ['en', 'id', 'th']);
    assert.match(list.headers.get('cache-control'), /^private, max-age=\d+$/);
    const etag = list.headers.get('etag');
    assert.ok(etag && etag.includes(list.data.version));
    assert.equal((await call('GET', '/api/geo/th/provinces', { headers: { 'If-None-Match': etag } })).status, 304);
    const districts = await call('GET', '/api/geo/th/provinces/1/districts');
    assert.ok(districts.data.items.some((d) => d.id === 1001 && d.en === 'Phra Nakhon'));
    const subs = await call('GET', '/api/geo/th/districts/1001/subdistricts');
    const first = subs.data.items.find((s) => s.id === 100101);
    assert.deepEqual(first.postcodes, ['10200']);
    for (const url of ['/api/geo/th/provinces/99999/districts', '/api/geo/th/provinces/abc/districts', '/api/geo/th/districts/99999/subdistricts', '/api/geo/th/districts/1e3/subdistricts']) {
      assert.equal((await call('GET', url)).status, 404, url);
    }
    signOut();
  });
}

module.exports = { geoChecks };
