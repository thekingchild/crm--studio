import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { createLocalization, type AuthUserSummary } from '@crm-studio/shared';

const Localization = createContext(createLocalization({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
export const useLocale = () => useContext(Localization);
export function StaffLocalization({ user, children }: { user: AuthUserSummary; children: ReactNode }) {
  const { locale, dateFormat, weekStartsOn } = user.prefs ?? {};
  const value = useMemo(
    () => createLocalization({ locale, dateFormat, weekStartsOn, timezone: user.timezone }),
    [locale, dateFormat, weekStartsOn, user.timezone],
  );
  useEffect(() => {
    const previous = document.documentElement.lang;
    document.documentElement.lang = value.locale;
    return () => {
      document.documentElement.lang = previous;
    };
  }, [value.locale]);
  return <Localization.Provider value={value}>{children}</Localization.Provider>;
}
