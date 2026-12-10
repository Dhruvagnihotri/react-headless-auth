/**
 * useAuth - Main hook for accessing authentication
 */

import { useContext } from 'react';
import { AuthContext, type AuthContextValue } from '../AuthContext';
import type { User } from '../../core/types';

/**
 * Access auth state and actions. Pass your user type to get it back typed:
 * `useAuth<MyUser>()`. The type is not checked at runtime; it should match
 * what your AuthProvider's backend (and transformUser hook) produce.
 */
export function useAuth<TUser = User>(): AuthContextValue<TUser> {
  const context = useContext(AuthContext) as AuthContextValue<TUser> | undefined;
  
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  
  return context;
}

export default useAuth;
