function initial(name: string): string | null {
  if (typeof window === "undefined") return null;
  return new URL(window.location.href).searchParams.get(name);
}

/**
 * Address of one choice alone. The server renders it too and does not know the
 * other parameters of the reader.
 */
function href(name: string, value: string): string {
  const params = new URLSearchParams([[name, value]]);
  return `?${params.toString()}`;
}

/** Keep a choice in the address, beside its other parameters and its section. */
function write(name: string, value: string): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.set(name, value);
  window.history.replaceState(
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

const TtscWebsiteBenchmarkGraphSearchParam = {
  href,
  initial,
  write,
};

export default TtscWebsiteBenchmarkGraphSearchParam;
