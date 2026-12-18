import { useCallback, useEffect, useState } from "react";
import { electronApi } from "../constants.js";

// Asked once per page: the main process answers once per launch anyway, and an effect may run
// twice.
let asked = false;

/**
 * What's new after an update (electron/whatsNew.cjs): on the first launch of a newer version,
 * { from, to, releases: [{ version, notes, url }], url } for the card, or null. Asked once
 * `ready` is true (the note is on screen and the launch intro has finished), so the card rises
 * over the app rather than under the intro.
 */
export function useWhatsNew(ready) {
  const [whatsNew, setWhatsNew] = useState(null);

  useEffect(() => {
    if (!ready || asked || !electronApi?.takeWhatsNew) {
      return;
    }
    asked = true;
    void electronApi.takeWhatsNew().then((value) => {
      if (value?.to) {
        setWhatsNew(value);
      }
    }, () => {});
  }, [ready]);

  const dismissWhatsNew = useCallback(() => setWhatsNew(null), []);
  return { whatsNew, dismissWhatsNew };
}
