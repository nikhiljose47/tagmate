import { createAction, props } from '@ngrx/store';
import { UserPreference } from '../../core/models/user-preference.model';

export const setUserPreference = createAction(
  '[UserPref] Set',
  props<{ pref: Partial<UserPreference> }>(),
);
