import React, { createContext, useContext, useEffect, useState } from 'react';
import { getDictionary, type Language } from '@rms/shared';

interface I18nContextValue {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: ReturnType<typeof getDictionary>;
}

const I18nContext = createContext<I18nContextValue | null>(null);
const STORAGE_KEY = 'rms_language';

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === 'ne' ? 'ne' : 'en';
  });

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  function setLanguage(lang: Language) {
    setLanguageState(lang);
    localStorage.setItem(STORAGE_KEY, lang);
  }

  return (
    <I18nContext.Provider value={{ language, setLanguage, t: getDictionary(language) }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
