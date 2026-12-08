/**
 * The single choke point of every output: each occurrence of each secret form becomes `***`. A short
 * password garbles the text where it matches; that is the price of never printing it.
 */
export function createScrubber(secrets: readonly string[]): (text: string) => string {
  const forms = [...new Set(secrets.filter((secret) => secret !== ''))].sort((a, b) => b.length - a.length);
  return (text) => {
    let result = text;
    for (const form of forms) {
      result = result.split(form).join('***');
    }
    return result;
  };
}
