import { postSource, withoutWrittenSource } from './post-source.util';

const of = (ingest: Record<string, unknown> | null) => postSource({ templateData: { ingest } });

describe('postSource', () => {
  it('names the publisher, never the importer', () => {
    expect(
      of({
        source: 'manual_gov',
        attribution:
          'Source: Information & Public Relations Department, Government of Kerala (https://pressrelease.kerala.gov.in)',
        license: 'Kerala Govt copyright policy (free reuse with acknowledgement)',
        source_url: 'https://pressrelease.kerala.gov.in/x',
      }),
    ).toEqual({
      name: 'Information & Public Relations Department, Government of Kerala',
      url: 'https://pressrelease.kerala.gov.in/x',
    });
    expect(of({ source: 'manual_event', attribution: 'HITEX' })?.name).toBe('HITEX');
  });

  it('keeps the licence where its terms ask for it', () => {
    const attribution = 'Event data: blr.today dataset (https://github.com/blr-today/dataset)';
    expect(of({ attribution, license: 'ODbL-1.0 / DbCL-1.0' })?.name).toBe(
      'blr.today dataset (ODbL-1.0 / DbCL-1.0)',
    );
  });

  it('says nothing rather than show an internal id or an unsafe link', () => {
    expect(of({ source: 'manual_business', attribution: null })).toBeNull();
    expect(of(null)).toBeNull();
    expect(postSource({})).toBeNull();
    expect(of({ attribution: 'X', source_url: 'javascript:alert(1)' })?.url).toBe('');
  });
});

describe('withoutWrittenSource', () => {
  it('drops only a closing source line', () => {
    expect(withoutWrittenSource('Apply now. Source: Kerala PSC (https://x.in)')).toBe('Apply now.');
    expect(withoutWrittenSource('Source: well\nWater is back')).toBe('Source: well\nWater is back');
  });
});
