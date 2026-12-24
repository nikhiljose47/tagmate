import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WorkspaceStateService } from './workspace-state.service';

const MANUAL_KEY = 'tagmate:device:feed-area';
const DETECTED_KEY = 'tagmate:device:feed-area-detected';
const HOOD_KEY = 'tagmate:device:hood';
const PROMPT_KEY = 'tagmate:device:feed-area-prompt-closed';
const KL = { areaId: 'kl-india', location: 'KL', country: 'India', hood: '', category: 'around' };

describe('WorkspaceStateService browsing area', () => {
  let fetchSpy: jasmine.Spy;
  let timeZoneSpy: jasmine.Spy;

  const clear = () =>
    [MANUAL_KEY, DETECTED_KEY, HOOD_KEY, PROMPT_KEY].forEach((key) => localStorage.removeItem(key));
  const answer = (body: unknown, status = 200) =>
    fetchSpy.and.resolveTo(new Response(JSON.stringify(body), { status }));
  const create = () => TestBed.inject(WorkspaceStateService);
  const area = (service: WorkspaceStateService) => {
    const scope = service.feedScope();
    return scope && `${scope.location}/${scope.source}`;
  };
  const store = (key: string, value: unknown, expiresAt?: number) =>
    localStorage.setItem(
      key,
      JSON.stringify({ version: key === DETECTED_KEY ? 2 : 1, value, expiresAt }),
    );

  const setTimeZone = (timeZone: string) =>
    timeZoneSpy.and.returnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);

  beforeEach(() => {
    clear();
    timeZoneSpy = spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions');
    setTimeZone('Asia/Kolkata');
    fetchSpy = spyOn(window, 'fetch');
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    clear();
  });

  for (const state of ['KA', 'KL', 'AS', 'DL']) {
    it(`starts a guest detected in ${state} there`, async () => {
      answer({ country: 'India', state });
      const service = create();
      await service.useAutomatic();
      expect(area(service)).toBe(`${state}/ip`);
    });
  }

  for (const [name, body, status] of [
    ['unknown', { country: null, state: null }, 200],
    ['an unknown state', { country: 'India', state: null }, 200],
    ['a made-up state', { country: 'India', state: 'ZZ' }, 200],
    ['malformed', ['?'], 200],
    ['rate limited', {}, 429],
    ['a server error', {}, 500],
  ] as const) {
    it(`falls back to KA, marked as a default, when detection is ${name}`, async () => {
      answer(body, status);
      const service = create();
      await service.useAutomatic();
      expect(area(service)).toBe('KA/fallback');
    });
  }

  it('starts a guest outside India on the whole country, also after a manual pick', async () => {
    setTimeZone('Europe/Lisbon');
    answer({ country: 'Portugal', state: null });
    const service = create();
    await service.useAutomatic();
    const scope = service.feedScope()!;
    expect(area(service)).toBe('Portugal/ip');
    expect(scope.areaId).toBe('portugal');

    service.pickArea(scope);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const next = create();
    expect(area(next)).toBe('Portugal/manual');
    expect(next.feedScope()!.areaId).toBe('portugal');
  });

  it('browses all of India when the connection exits abroad but the device is on India time', async () => {
    answer({ country: 'Singapore', state: null });
    const service = create();
    await service.useAutomatic();
    expect(area(service)).toBe('India/ip');
    expect(service.feedScope()!.areaId).toBe('india');
  });

  it('asks for the state only on that mismatch, until one is picked or the prompt is closed', async () => {
    answer({ country: 'India', state: 'KL' });
    const service = create();
    await service.useAutomatic();
    expect(service.needsState()).toBeFalse();

    service.forgetArea();
    answer({ country: 'Singapore', state: null });
    await service.useAutomatic();
    expect(service.needsState()).toBeTrue();
    service.closeStatePrompt();
    expect(service.needsState()).toBeFalse();
    expect(localStorage.getItem(PROMPT_KEY)).not.toBeNull();

    service.pickState('Kerala', 'India');
    expect(area(service)).toBe('KL/manual');
    expect(JSON.parse(localStorage.getItem(MANUAL_KEY)!).value.state).toBe('KL');
  });

  describe('locate', () => {
    const at = (latitude: number, longitude: number) =>
      spyOn(navigator.geolocation, 'getCurrentPosition').and.callFake((done) =>
        done({ coords: { latitude, longitude } } as GeolocationPosition),
      );

    it('uses the state the device is in, sending only a rounded position', async () => {
      at(9.591234, 76.522345);
      answer({ address: { state: 'Kerala', country_code: 'in' } });
      const service = create();
      expect(await service.locate()).toBe('found');
      expect(area(service)).toBe('KL/manual');
      expect(fetchSpy).toHaveBeenCalledOnceWith('/api/nominatim/reverse?lat=9.59&lon=76.52');
    });

    it('understands a state named in the local language, and other countries', async () => {
      at(1, 1);
      answer({ address: { state: 'കേരളം', 'ISO3166-2-lvl4': 'IN-KL', country_code: 'in' } });
      const service = create();
      await service.locate();
      expect(area(service)).toBe('KL/manual');
      answer({ address: { state: 'Bayern', country: 'Deutschland', country_code: 'de' } });
      await service.locate();
      expect(area(service)).toBe('Germany/manual');
      expect(service.feedScope()!.areaId).toBe('germany');
    });

    it('changes nothing when refused or when the lookup fails', async () => {
      const position = spyOn(navigator.geolocation, 'getCurrentPosition');
      position.and.callFake((_done, fail) => fail!({ code: 1 } as GeolocationPositionError));
      const service = create();
      expect(await service.locate()).toBe('denied');
      position.and.callFake((done) =>
        done({ coords: { latitude: 1, longitude: 1 } } as GeolocationPosition),
      );
      answer({}, 502);
      expect(await service.locate()).toBe('failed');
      expect(service.feedScope()).toBeNull();
    });

    it('does not override a state picked while it was looking', async () => {
      let found!: PositionCallback;
      spyOn(navigator.geolocation, 'getCurrentPosition').and.callFake((done) => (found = done));
      answer({ address: { state: 'Karnataka', country_code: 'in' } });
      const service = create();
      const done = service.locate();
      service.pickState('KL', 'India');
      found({ coords: { latitude: 1, longitude: 1 } } as GeolocationPosition);
      await done;
      expect(area(service)).toBe('KL/manual');
    });
  });

  it('corrects an already remembered foreign country the same way', async () => {
    store(DETECTED_KEY, { area: { state: '', country: 'Singapore' } }, Date.now() + 1000);
    const service = create();
    await service.useAutomatic();
    expect(area(service)).toBe('India/ip');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back when the endpoint is unreachable, and does not retry at once', async () => {
    fetchSpy.and.rejectWith(new TypeError('offline'));
    await create().useAutomatic();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const next = create();
    await next.useAutomatic();
    expect(area(next)).toBe('KA/fallback');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('uses a fresh cached state without a request, and looks an expired one up once', async () => {
    store(DETECTED_KEY, { area: { state: 'KL', country: 'India' } }, Date.now() + 1000);
    const service = create();
    await service.useAutomatic();
    expect(area(service)).toBe('KL/ip');
    expect(fetchSpy).not.toHaveBeenCalled();

    store(DETECTED_KEY, { area: { state: 'KL', country: 'India' } }, Date.now() - 1);
    answer({ country: 'India', state: 'KA' });
    await Promise.all([service.useAutomatic(), service.useAutomatic()]);
    expect(area(service)).toBe('KA/ip');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('starts on the fallback at the deadline and lets a late answer correct it', async () => {
    jasmine.clock().install();
    let respond!: (response: Response) => void;
    fetchSpy.and.returnValue(new Promise<Response>((resolve) => (respond = resolve)));
    const service = create();
    const done = service.useAutomatic();
    jasmine.clock().tick(999);
    expect(service.feedScope()).toBeNull();
    jasmine.clock().tick(1);
    expect(area(service)).toBe('KA/fallback');

    respond(new Response(JSON.stringify({ country: 'India', state: 'KL' })));
    await done;
    expect(area(service)).toBe('KL/ip');
  });

  it('keeps an area picked while detection is in flight', async () => {
    let respond!: (response: Response) => void;
    fetchSpy.and.returnValue(new Promise<Response>((resolve) => (respond = resolve)));
    const service = create();
    const done = service.useAutomatic();
    service.pickArea(KL);
    respond(new Response(JSON.stringify({ country: 'India', state: 'KA' })));
    await done;
    expect(area(service)).toBe('KL/manual');
  });

  it('restores a picked area over detection and the account home', async () => {
    store(MANUAL_KEY, { state: 'KL', country: 'India' });
    const service = create();
    expect(area(service)).toBe('KL/manual');
    await service.useAutomatic();
    service.useHome({ state: 'KA', country: 'India' });
    expect(area(service)).toBe('KL/manual');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('lets the account home replace a pending detection', async () => {
    let respond!: (response: Response) => void;
    fetchSpy.and.returnValue(new Promise<Response>((resolve) => (respond = resolve)));
    const service = create();
    const done = service.useAutomatic();
    service.useHome({ state: 'TS', country: 'India' });
    respond(new Response(JSON.stringify({ country: 'India', state: 'KA' })));
    await done;
    expect(area(service)).toBe('TS/home');
  });

  it('forgets the picked area on request and detects again', async () => {
    answer({ country: 'India', state: 'KA' });
    const service = create();
    service.pickArea(KL);
    service.forgetArea();
    expect(localStorage.getItem(MANUAL_KEY)).toBeNull();
    await service.useAutomatic();
    expect(area(service)).toBe('KA/ip');
  });

  it('keeps an answer to the old state question, but not an old detected or default hood', () => {
    const hood = { state: 'KL', country: 'India', district: '', place: '' };
    localStorage.setItem(HOOD_KEY, JSON.stringify({ ...hood, coords: { lat: 10, lng: 76 } }));
    expect(create().feedScope()).toBeNull();

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    localStorage.setItem(HOOD_KEY, JSON.stringify({ ...hood, coords: { lat: 0, lng: 0 } }));
    expect(area(create())).toBe('KL/manual');
  });

  it('survives corrupt and blocked storage', async () => {
    answer({ country: 'India', state: 'KL' });
    localStorage.setItem(MANUAL_KEY, '{oops');
    store(DETECTED_KEY, 7);
    spyOn(Storage.prototype, 'setItem').and.throwError('blocked');
    const service = create();
    await service.useAutomatic();
    expect(area(service)).toBe('KA/fallback');

    spyOn(Storage.prototype, 'getItem').and.throwError('blocked');
    await service.useAutomatic();
    await service.useAutomatic();
    expect(area(service)).toBe('KL/ip');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
