import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  ErrorHandler,
  provideZonelessChangeDetection,
  isDevMode,
} from '@angular/core';
import { provideRouter, TitleStrategy, withInMemoryScrolling } from '@angular/router';
import { provideClientHydration, withEventReplay } from '@angular/platform-browser';
import { provideStore } from '@ngrx/store';

import { routes } from './app.routes';
import {
  userPrefReducer,
  hoodPersistMetaReducer,
} from './store/user-preferences/user-preference.reducer';
import { errorInterceptor } from './core/interceptors/error.interceptor';
import { loggingInterceptor } from './core/interceptors/logging.interceptor';
import { GlobalErrorHandler } from './core/handlers/global-error.handler';
import { TAG_REPOSITORY } from './core/repositories/repository.tokens';
import { SupabaseTagRepository } from './core/repositories/implementations/supabase-tag.repository';
import { USER_REPOSITORY } from './core/repositories/repository.tokens';
import { SupabaseUserRepository } from './core/repositories/implementations/supabase-user.repository';
import { provideServiceWorker } from '@angular/service-worker';
import { environment } from './environments/environment';
import { SeoService } from './core/services/seo.service';
import { validateEnvironment } from './environments/environment.validation';

validateEnvironment(environment);

export const appConfig: ApplicationConfig = {
  providers: [
    provideHttpClient(withFetch(), withInterceptors([loggingInterceptor, errorInterceptor])),
    provideZonelessChangeDetection(),
    // Restores the window's scroll offset on browser Back/Forward — was left
    // at Angular's default (disabled) app-wide, so Back always landed at the
    // top of the page. The home feed's own scroller is a separate inner element
    // (not window scroll), so this doesn't touch its scroll-snap behavior.
    provideRouter(routes, withInMemoryScrolling({ scrollPositionRestoration: 'enabled' })),
    { provide: TitleStrategy, useExisting: SeoService },
    provideClientHydration(withEventReplay()),
    provideStore({ userPref: userPrefReducer }, { metaReducers: [hoodPersistMetaReducer] }),
    { provide: ErrorHandler, useClass: GlobalErrorHandler },
    { provide: TAG_REPOSITORY, useClass: SupabaseTagRepository },
    { provide: USER_REPOSITORY, useClass: SupabaseUserRepository },
    provideServiceWorker('ngsw-worker.js', {
      enabled: !isDevMode(),
      registrationStrategy: 'registerWhenStable:30000',
    }),
  ],
};
