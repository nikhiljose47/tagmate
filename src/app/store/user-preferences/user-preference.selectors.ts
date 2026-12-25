import { createSelector, createFeatureSelector } from '@ngrx/store';
import { UserPreference } from '../../core/models/user-preference.model';

export const selectUserPrefState = createFeatureSelector<UserPreference>('userPref');

export const selectHood = createSelector(selectUserPrefState, (s) => s.hood);
