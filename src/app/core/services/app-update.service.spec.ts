import { TestBed } from '@angular/core/testing';
import { SwUpdate, VersionEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { AppUpdateService } from './app-update.service';

describe('AppUpdateService', () => {
  let versionUpdates: Subject<VersionEvent>;
  let unrecoverable: Subject<{ type: 'UNRECOVERABLE_STATE'; reason: string }>;

  beforeEach(() => {
    versionUpdates = new Subject<VersionEvent>();
    unrecoverable = new Subject<{ type: 'UNRECOVERABLE_STATE'; reason: string }>();

    TestBed.configureTestingModule({
      providers: [
        AppUpdateService,
        {
          provide: SwUpdate,
          useValue: {
            isEnabled: true,
            versionUpdates,
            unrecoverable,
            checkForUpdate: jasmine.createSpy('checkForUpdate').and.resolveTo(false),
          },
        },
      ],
    });
  });

  const ready: VersionEvent = {
    type: 'VERSION_READY',
    currentVersion: { hash: 'old' },
    latestVersion: { hash: 'new' },
  };

  it('switches by itself when just opened and untouched', () => {
    const service = TestBed.inject(AppUpdateService);
    const reloadSpy = spyOn(service as unknown as { hardReload: () => void }, 'hardReload');

    versionUpdates.next(ready);

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(service.newVersionReady()).toBeFalse();
  });

  it('asks instead of reloading an untouched page that has been open a while', () => {
    const service = TestBed.inject(AppUpdateService);
    const reloadSpy = spyOn(service as unknown as { hardReload: () => void }, 'hardReload');
    const later = Date.now() + 61_000;
    spyOn(Date, 'now').and.returnValue(later);

    versionUpdates.next(ready);

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(service.newVersionReady()).toBeTrue();
    service.dismiss();
    expect(service.newVersionReady()).toBeFalse();
  });

  it('asks before refreshing once the page has been used, and after a long absence reloads', () => {
    const service = TestBed.inject(AppUpdateService);
    const reloadSpy = spyOn(
      service as unknown as { hardReload: () => void },
      'hardReload',
    ).and.stub();

    document.dispatchEvent(new Event('pointerdown'));
    versionUpdates.next(ready);

    expect(service.newVersionReady()).toBeTrue();
    expect(reloadSpy).not.toHaveBeenCalled();

    const visibility = spyOnProperty(document, 'visibilityState');
    const now = spyOn(Date, 'now');
    const awayFor = (ms: number) => {
      now.and.returnValue(0);
      visibility.and.returnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      now.and.returnValue(ms);
      visibility.and.returnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    };

    awayFor(60_000);
    expect(reloadSpy).not.toHaveBeenCalled();
    awayFor(31 * 60_000);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('allows the notice to be dismissed', () => {
    const service = TestBed.inject(AppUpdateService);
    unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'Missing cached asset' });

    expect(service.updateReady()).toBeTrue();
    service.dismiss();
    expect(service.updateReady()).toBeFalse();
  });

  it('requests a refresh when the current version is unrecoverable', () => {
    const service = TestBed.inject(AppUpdateService);

    unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'Missing cached asset' });

    expect(service.updateReady()).toBeTrue();
  });
});
