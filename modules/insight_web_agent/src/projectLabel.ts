export const projectLabel = (name: string): string => name.split(/[\\/]/).filter(Boolean).pop() || name;
