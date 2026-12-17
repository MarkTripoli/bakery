import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  applyThemeToDocument,
  persistTheme,
  readStoredTheme,
  type ResolvedTheme,
  resolveTheme,
  type Theme,
  themeMediaQuery,
} from "./theme.ts";

type ThemeContextValue = {
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: Theme) => void;
  theme: Theme;
};
const ThemeContext = createContext<ThemeContextValue | null>(null);

type ThemeProviderProps = {
  children: ReactNode;
  locale?: string;
  direction?: "ltr" | "rtl";
};

export function ThemeProvider(
  { children, direction = "ltr", locale }: ThemeProviderProps,
) {
  const [theme, setThemeState] = useState<Theme>(readStoredTheme);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    resolveTheme(readStoredTheme())
  );

  const setTheme = useCallback((nextTheme: Theme) => {
    persistTheme(nextTheme);
    setThemeState(nextTheme);
    setResolvedTheme(applyThemeToDocument(nextTheme));
  }, []);

  useEffect(() => {
    const media = themeMediaQuery();
    if (!media || theme !== "system") return;
    const update = () => {
      setResolvedTheme(resolveTheme("system", media.matches));
      applyThemeToDocument("system");
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [theme]);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  useEffect(() => {
    const root = globalThis.document?.documentElement;
    if (!root) return;
    if (locale) root.lang = locale;
    root.dir = direction;
  }, [direction, locale]);

  const value = useMemo(() => ({ resolvedTheme, setTheme, theme }), [
    resolvedTheme,
    setTheme,
    theme,
  ]);
  return (
    <ThemeContext.Provider value={value}>
      <div
        data-ui-component="themeProvider"
        data-state={theme === resolvedTheme ? "default" : "resolved"}
        data-theme={resolvedTheme}
        data-variant={theme}
        dir={direction}
        lang={locale}
      >
        {children}
      </div>
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("useTheme must be used within ThemeProvider");
  return value;
}
