// Keep public lesson indices across guest login and route changes, until logout.
export const lessonProgress: { read: readonly number[] } = { read: [] };
