import { Hood } from '../models/hood.model';
import {
  areaIdOf,
  INDIAN_STATES,
  placeCode,
  stateCode,
  stateName,
  stateSpellings,
} from './state-codes';

describe('state codes', () => {
  it('maps every spelling of a state to one code', () => {
    for (const spelling of ['Karnataka', 'KA', ' karnataka ', 'Karnātaka']) {
      expect(stateCode(spelling, 'India')).toBe('KA');
    }
    expect(stateCode('National Capital Territory of Delhi', 'India')).toBe('DL');
    expect(stateCode('Jammu & Kashmir', 'India')).toBe('JK');
    expect(stateName('KA')).toBe('Karnataka');
  });

  it('leaves regions of other countries alone', () => {
    expect(stateCode('Punjab', 'Pakistan')).toBe('Punjab');
    expect(stateCode('GA', 'United States')).toBe('GA');
    expect(stateName('GA', 'United States')).toBe('GA');
  });

  it('has no spelling shared by two states', () => {
    const all = INDIAN_STATES.flatMap((s) => [s.code, s.name, ...(s.aliases ?? [])]).map((s) =>
      s.toLowerCase(),
    );
    expect(new Set(all).size).toBe(all.length);
  });

  it('gives one area id however the state is written', () => {
    expect(areaIdOf('Karnataka', 'India')).toBe('ka-india');
    expect(areaIdOf('KA', 'IN')).toBe('ka-india');
    expect(areaIdOf('', 'India')).toBe('india');
    expect(areaIdOf('Karnataka', '')).toBe('');
  });

  it('still finds rows saved with the full name', () => {
    expect(stateSpellings('KA', 'India')).toEqual(['KA', 'Karnataka']);
    expect(stateSpellings('Texas', 'United States')).toEqual(['Texas']);
  });

  it('upgrades a hood cached with the old name', () => {
    expect(new Hood({ state: 'Kerala', country: 'India' }).state).toBe('KL');
  });
});

describe('placeCode', () => {
  it('uses the familiar Kerala code', () => {
    expect(placeCode('Kerala')).toBe('KL');
    expect(placeCode('KL')).toBe('KL');
  });

  it('derives a compact fallback for an unmapped place', () => {
    expect(placeCode('Example Region')).toBe('ER');
  });

  it('badges countries with their standard code', () => {
    const codes = {
      Germany: 'DE',
      Georgia: 'GE',
      'United States': 'US',
      'United Kingdom': 'GB',
      'Sierra Leone': 'SL',
      Singapore: 'SG',
      Portugal: 'PT',
      Russia: 'RU',
      India: 'IN',
      Kerala: 'KL',
      California: 'CA',
    };
    for (const [name, code] of Object.entries(codes)) expect(placeCode(name)).toBe(code);
  });
});
