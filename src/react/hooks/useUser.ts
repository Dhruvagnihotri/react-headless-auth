/**
 * useUser - Hook for accessing user data
 */

import { useAuth } from './useAuth';

export function useUser() {
  const { user, loading, refreshUser, updateUser } = useAuth();

  return {
    user,
    refreshUser,
    updateUser,
    // True while the initial auth check is running. This used to be
    // `user === null`, which read as "loading" forever for a signed-out
    // visitor, so `if (isLoading) return <Spinner />` never resolved.
    isLoading: loading,
  };
}

export default useUser;
