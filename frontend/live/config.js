/* Where the live page gets its data.

   API_BASE: the teammate's backend. On their laptop, `ipconfig getifaddr en0`
   prints the address; put it here, e.g. 'http://192.168.1.20:8000'.
   Leave it '' to use the example files in mock/.

   A ?api=... in the page URL overrides this, and ?api=mock forces the example files.
   If the backend can't be reached (venue Wi-Fi often blocks laptop-to-laptop
   traffic), the page falls back to the example files and says so in the badge. */
window.LNG_CONFIG = {
  API_BASE: 'http://172.20.3.156:8000',   // jzs87's laptop (ipconfig getifaddr en0), venue Wi-Fi
  PROBE_TIMEOUT_MS: 2500,
};
