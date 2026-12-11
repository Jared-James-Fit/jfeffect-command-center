const DOCUMENT_MIME: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Files providers can omit the MIME or report a generic binary type. */
export function chatAttachmentMime(file: Pick<File, "type" | "name">) {
  const supplied = file.type.trim().toLowerCase();
  if (supplied && supplied !== "application/octet-stream" && supplied !== "binary/octet-stream") return supplied;
  const suffix = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  return (suffix && DOCUMENT_MIME[suffix]) || supplied;
}
