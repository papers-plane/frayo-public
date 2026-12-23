// Local navigation adapter for Gallery PhotoDetail. IDs are validated by the SDK.
export const galleryUrl = (_site: string, _gallery: string) => "";
export const photoUrl = (_site: string, _gallery: string, id: string) =>
  "#view-" + id;
