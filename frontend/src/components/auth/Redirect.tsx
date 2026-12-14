import { type NavigateOptions, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';

/**
 * Replaces the current history entry with the given target, once per distinct
 * target. TanStack's `Navigate` navigates again on every render with new
 * props, and a gate re-renders while the target route still loads, so it loops.
 */
export function Redirect(props: NavigateOptions) {
  const navigate = useNavigate();
  const latest = useRef(props);
  latest.current = props;
  const target = JSON.stringify([props.to, props.search]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: navigate once per distinct target, not once per props object.
  useEffect(() => {
    void navigate({ ...latest.current, replace: true });
  }, [target, navigate]);
  return null;
}
