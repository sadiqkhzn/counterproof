import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMetar } from '../src/metar.ts';
import { evaluate } from '../src/rules.ts';

const rules = (raw: string) => evaluate(parseMetar(raw)).map((h) => h.rule);

test('parses a US METAR with statute miles and altimeter, ignoring remarks', () => {
  const m = parseMetar('KJFK 200551Z 11008KT 10SM FEW040 SCT075 BKN100 BKN250 18/12 A3015 RMK AO2 SLP208 T01830117');
  assert.equal(m.station, 'KJFK');
  assert.deepEqual(m.wind, { directionDeg: 110, variable: false, speedKt: 8, gustKt: null });
  assert.equal(m.visibilityM, 16093);
  assert.equal(m.clouds.length, 4);
  assert.equal(m.temperatureC, 18);
  assert.deepEqual(rules(m.raw), []);
});

test('parses an ICAO METAR with AUTO and metre visibility', () => {
  const m = parseMetar('EGLL 200520Z AUTO 27009KT 9999 FEW022 16/14 Q1022');
  assert.equal(m.auto, true);
  assert.equal(m.visibilityM, 10000);
  assert.deepEqual(rules(m.raw), []);
});

test('flags a thunderstorm with gusts and CB clouds', () => {
  const m = parseMetar('KMIA 151853Z 09015G28KT 2SM +TSRA BKN010CB OVC030 25/23 A2992');
  assert.equal(m.wind?.gustKt, 28);
  assert.equal(m.clouds[0]?.convective, 'CB');
  assert.deepEqual(rules(m.raw), ['THUNDERSTORM']);
});

test('flags fog with low RVR and vertical visibility', () => {
  const r = rules('EGSS 010620Z 00000KT 0150 R22/0300N FG VV001 08/08 Q1025');
  assert.ok(r.includes('LOW_VISIBILITY'));
  assert.ok(r.includes('LOW_CEILING'));
});

test('flags freezing rain', () => {
  assert.deepEqual(rules('CYUL 201300Z 05012KT 3SM -FZRA BR OVC008 M01/M02 A2990'), ['FREEZING_PRECIPITATION']);
  assert.equal(parseMetar('CYUL 201300Z 05012KT 3SM -FZRA BR OVC008 M01/M02 A2990').temperatureC, -1);
});

test('combines mixed-fraction statute visibility', () => {
  const m = parseMetar('KORD 121651Z 31022G38KT 1 1/2SM -SN BLSN BKN015 M08/M12 A3001');
  assert.equal(m.visibilityM, 2414);
  assert.equal(m.weather.length, 2);
  assert.deepEqual(rules(m.raw), []);
});

test('flags heavy snow but not light snow', () => {
  assert.deepEqual(rules('ENGM 101150Z 02012KT 0600 +SN VV004 M05/M06 Q0998'), ['HEAVY_SNOW_OR_ICE', 'LOW_VISIBILITY']);
});

test('treats CAVOK as good visibility and stops at trend groups', () => {
  const m = parseMetar('LEMD 201200Z 24005KT CAVOK 25/10 Q1018 TEMPO 4000 TSRA');
  assert.equal(m.cavok, true);
  assert.equal(m.visibilityM, 10000);
  assert.deepEqual(m.weather, []);
  assert.deepEqual(rules(m.raw), []);
});

test('converts metres-per-second wind to knots', () => {
  const m = parseMetar('UUEE 201200Z 18007MPS 9999 SCT030 10/05 Q1010 NOSIG');
  assert.equal(m.wind?.speedKt, 14);
});

test('flags strong wind by sustained speed or gust', () => {
  assert.deepEqual(rules('EGPH 081220Z 25038G52KT 9999 SCT020 09/03 Q0985'), ['STRONG_WIND']);
  assert.deepEqual(rules('EGPH 081220Z 25030G46KT 9999 SCT020 09/03 Q0985'), ['STRONG_WIND']);
  assert.deepEqual(rules('EGPH 081220Z 25030G40KT 9999 SCT020 09/03 Q0985'), []);
});

test('records variable wind and recent thunderstorm', () => {
  const m = parseMetar('LFPG 201230Z VRB03KT 9999 SCT040 22/14 Q1016 RETS');
  assert.equal(m.wind?.variable, true);
  assert.equal(m.wind?.directionDeg, null);
  assert.deepEqual(m.recentWeather, ['TS']);
  assert.deepEqual(rules(m.raw), []);
});

test('ignores NIL reports, NSW, wind-shear and runway-state groups', () => {
  const nil = parseMetar('EGSS 010620Z NIL');
  assert.equal(nil.wind, null);
  assert.equal(nil.visibilityM, null);
  const egll = parseMetar('EGLL 011220Z 24015KT 9999 NSW SCT020 12/08 Q1010 WS R27L');
  assert.deepEqual(egll.weather, []);
  assert.deepEqual(egll.rvr, []);
  const lfpg = parseMetar('LFPG 011200Z 18010KT 4000 1500SW -RA BKN008 11/10 Q1004 R27L/290050');
  assert.equal(lfpg.visibilityM, 4000);
  assert.deepEqual(lfpg.rvr, []);
});

test('takes the lower bound of a variable RVR reported in feet', () => {
  const m = parseMetar('KJFK 010651Z 27015KT 1/2SM R04R/2400V3000FT FG VV002 10/10 A2990');
  assert.deepEqual(m.rvr, [{ runway: '04R', metres: 732 }]);
  assert.equal(m.visibilityM, 805);
});

test('flags vicinity thunderstorm and volcanic ash', () => {
  assert.deepEqual(rules('KDEN 201800Z 27010KT 10SM VCTS SCT080CB 28/05 A3010'), ['THUNDERSTORM']);
  assert.deepEqual(rules('NZAA 201800Z 27010KT 5000 VA SCT080 18/05 Q1010'), ['SEVERE_PHENOMENON']);
});
