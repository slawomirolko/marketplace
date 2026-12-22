import { useCallback, useState } from "react";

const readFlag = (key: string): boolean => {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};

const writeFlag = (key: string, value: boolean): void => {
  try {
    window.localStorage.setItem(key, value ? "1" : "0");
  } catch {
    return;
  }
};

export const useStoredFlag = (key: string): [boolean, (value: boolean) => void] => {
  const [value, setValue] = useState(() => readFlag(key));
  const change = useCallback(
    (next: boolean) => {
      setValue(next);
      writeFlag(key, next);
    },
    [key],
  );
  return [value, change];
};
