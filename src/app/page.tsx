/* eslint-disable @next/next/no-img-element, jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions, react/no-unescaped-entities */
"use client";

// Home page: exact port of the owner's landing HTML (Dec 4 2026), scoped .cmv2.
// Copy/layout/animations are his HTML verbatim; placeholder hrefs wire to real routes:
// #jobs -> useViewJobsHref(VIEW_JOBS_AUTH_HREF): session-aware, the sign-up form carrying the demo's entry for a
// guest and today's sign-up destination for a reader with a session (owner, 19 Dec: view job, sign up, category,
// demo, payment, onboarding). The constant stays named here because the landing guards assert it., #match -> /signup, #signup -> /signup,
// #contact -> /contact, footer "#" -> existing routes/socials. Founder socials -> his real Instagram/LinkedIn
// (owner, 5 Dec 2026, new tab + noopener); founder mail -> support@careermonke.com (owner call, 12 Nov 2026).
import { VIEW_JOBS_AUTH_HREF } from "@/lib/landing/viewJobsHref";
import { useViewJobsHref } from "@/lib/landing/useViewJobsHref";
import React, { useEffect, useState } from "react";
import "@/styles/sora-local.css";
import "@/styles/careermonke-landing-v2.css";
import CmJobHub from "@/components/landing/CmJobHub";
import LandingSectionTracker from "@/components/analytics/LandingSectionTracker";
import { initCareerMonkeLandingV2 } from "@/components/landing/careermonke-landing-v2-runtime";

export default function HomePage() {
  const viewJobsHref = useViewJobsHref(VIEW_JOBS_AUTH_HREF);
  useEffect(() => initCareerMonkeLandingV2(), []);
  // The session module is imported DYNAMICALLY, inside the effect: a static import pulled it and the Supabase client into
  // the landing route's first-load bundle (962,896 bytes against an 840,000 budget). This fetches it after paint, so the
  // first-load bundle is untouched. null means "not answered yet", which is the state that renders no link at all.
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    import("@/lib/auth/session")
      .then((session) => session.getAuthUser())
      .then((u) => { if (!cancelled) setSignedIn(Boolean(u)); })
      .catch(() => { if (!cancelled) setSignedIn(false); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    // Owner globe (his HTML): cobe is bundled inside this static module, no npm dependency or CDN.
    let stop: (() => void) | undefined;
    let cancelled = false;
    const globeSrc: string = "/landing/cm-globe.js";
    import(/* webpackIgnore: true */ globeSrc)
      .then((m: unknown) => {
        if (cancelled) return;
        stop = (m as { initCmGlobe: () => () => void }).initCmGlobe();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (stop) stop();
    };
  }, []);

  return (
    <div className="min-h-screen cmv2">
      {/* Section-level reach, once per section per page load. Renders nothing and changes no markup. */}
      <LandingSectionTracker />
      <link rel="preload" href="/fonts/sora/sora-1.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />

<svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
<symbol id="laurel" viewBox="0 0 14 34" fill="currentColor"><path d="M12 33C5 27 3 17 6 3" stroke="currentColor" strokeWidth="1.4" fill="none" /><ellipse cx="4" cy="8" rx="2.2" ry="4" transform="rotate(-25 4 8)" /><ellipse cx="3.4" cy="15.5" rx="2.2" ry="4" transform="rotate(-40 3.4 15.5)" /><ellipse cx="4.6" cy="23" rx="2.2" ry="4" transform="rotate(-58 4.6 23)" /><ellipse cx="9" cy="10" rx="1.8" ry="3.3" transform="rotate(25 9 10)" /><ellipse cx="9.6" cy="18" rx="1.8" ry="3.3" transform="rotate(35 9.6 18)" /><ellipse cx="10.4" cy="26" rx="1.8" ry="3.3" transform="rotate(45 10.4 26)" /></symbol>
<symbol id="cm-logo" viewBox="0 0 1600 342"><path fill="currentColor" fillRule="evenodd" d="M1198.1 325.5C1179.7 320.3 1164.3 304.3 1161.0 287.0C1155.3 256.8 1172.2 230.6 1203.0 222.1C1215.1 218.7 1222.5 217.8 1240.0 217.9C1264.7 217.9 1285.2 221.1 1343.6 233.5C1398.5 245.3 1422.7 249.1 1454.1 251.2C1467.7 252.1 1474.4 252.1 1483.1 251.2C1508.2 248.6 1525.0 244.0 1536.7 236.7C1543.6 232.5 1551.9 223.8 1554.6 218.1C1557.0 213.2 1556.8 205.2 1554.2 199.8C1549.0 189.1 1536.0 188.4 1518.5 198.0C1507.4 204.1 1499.8 206.3 1490.0 206.3C1472.5 206.2 1456.8 199.8 1445.8 188.1C1442.3 184.4 1438.2 179.4 1436.8 176.9C1430.4 166.0 1426.1 144.7 1427.5 131.0C1429.5 111.4 1435.4 97.5 1446.4 86.6C1457.8 75.2 1470.9 70.0 1488.5 70.0C1514.7 70.0 1533.1 84.0 1541.1 110.0C1543.1 116.3 1543.4 119.7 1543.5 131.7C1543.5 144.0 1543.3 146.2 1541.7 147.7C1540.1 149.3 1536.7 149.5 1501.7 150.0L1463.5 150.5L1463.8 153.5C1464.7 161.3 1472.3 171.8 1479.5 175.1C1481.9 176.2 1485.9 177.0 1489.5 177.0C1494.9 177.0 1496.7 176.4 1507.5 171.0C1521.6 163.9 1528.5 162.0 1539.5 162.0C1564.8 162.0 1582.4 177.4 1586.0 202.8C1588.6 221.4 1581.9 238.4 1566.1 253.2C1554.3 264.3 1541.4 270.9 1521.4 276.0C1505.9 280.0 1496.3 281.0 1471.5 281.0C1437.9 281.0 1410.2 277.7 1362.5 267.8C1273.6 249.5 1258.6 247.0 1237.5 247.0C1217.1 247.0 1204.0 250.9 1196.2 259.4C1187.7 268.6 1187.8 282.8 1196.3 291.4C1202.7 297.7 1211.0 299.6 1219.0 296.4C1223.8 294.5 1224.5 293.3 1225.5 286.0C1226.4 279.0 1228.3 275.7 1233.0 273.1C1237.7 270.5 1242.0 270.4 1247.0 273.0C1257.2 278.2 1257.7 296.8 1248.0 310.3C1244.4 315.3 1235.9 321.7 1229.3 324.3C1222.8 327.0 1205.6 327.6 1198.1 325.5ZM83.3 205.6C55.0 200.2 32.5 182.4 21.8 156.9C15.9 142.9 14.6 134.5 14.6 112.5C14.6 95.2 14.9 91.3 16.8 83.7C22.5 61.0 34.8 41.8 50.8 30.8C74.8 14.3 111.4 10.9 140.0 22.6C157.3 29.6 171.2 43.7 178.0 61.0C180.4 67.0 180.9 71.5 179.3 73.1C177.8 74.6 151.8 81.1 149.4 80.6C148.0 80.2 146.4 78.0 144.5 73.4C138.7 59.8 127.1 51.4 110.7 48.8C95.1 46.4 78.6 51.6 68.2 62.1C61.2 69.1 54.6 82.4 52.4 93.9C50.4 104.3 50.9 126.3 53.5 135.5C56.1 144.9 60.6 153.4 66.2 159.5C72.0 165.9 77.6 169.5 85.8 172.0C110.0 179.6 134.7 170.7 143.5 151.2C147.3 142.8 147.5 142.5 150.2 142.2C154.2 141.7 177.3 147.8 179.4 150.0C181.3 151.8 181.3 152.0 178.6 159.2C170.5 181.5 152.5 197.0 126.5 204.2C117.2 206.8 93.5 207.5 83.3 205.6ZM226.6 205.9C220.1 205.0 211.4 201.3 206.2 197.4C201.6 193.8 196.5 185.6 194.4 178.6C193.2 174.1 192.9 170.3 193.2 163.3C193.7 155.3 194.2 153.0 197.0 147.5C202.5 136.7 212.4 129.4 227.1 125.4C234.8 123.3 253.6 123.0 262.3 124.9C265.5 125.6 268.4 125.9 268.8 125.6C269.1 125.2 269.3 121.7 269.2 117.7C268.9 108.8 266.1 102.5 261.0 99.5C258.2 97.9 255.7 97.5 248.5 97.5C238.0 97.5 234.3 99.1 229.5 105.7C227.9 108.0 225.9 110.1 225.2 110.4C222.9 111.4 200.6 106.2 199.2 104.3C197.7 102.2 197.7 101.4 199.5 95.3C201.3 89.3 207.3 82.1 213.6 78.4C223.0 72.9 231.4 70.8 246.5 70.3C267.4 69.6 279.5 72.7 289.9 81.6C295.2 86.2 298.3 91.0 301.1 99.2C303.2 105.1 303.4 107.8 303.9 139.1C304.4 165.4 304.8 173.1 305.9 174.3C306.7 175.4 308.8 176.0 311.4 176.0C313.7 176.0 316.1 176.5 316.8 177.2C317.6 178.0 318.0 182.1 318.0 189.0C318.0 198.0 317.7 199.9 316.2 201.3C313.5 203.8 304.6 205.3 295.9 204.8C285.0 204.2 279.6 201.3 275.1 193.7L271.7 187.9L266.8 193.4C261.1 199.9 252.4 204.6 243.5 206.0C236.7 207.1 234.9 207.1 226.6 205.9ZM471.5 205.6C456.5 202.6 446.5 197.3 437.1 187.5C425.3 175.0 420.3 162.1 419.3 141.5C417.7 107.6 431.2 83.7 457.9 73.2C463.9 70.8 465.7 70.6 479.0 70.6C491.9 70.6 494.2 70.9 499.5 72.9C523.2 82.2 535.0 102.2 535.0 132.7C535.0 144.5 534.9 145.2 532.5 147.5L530.1 150.0L492.5 150.0C450.1 150.0 453.5 149.2 456.6 158.3C458.7 164.6 465.0 171.3 471.7 174.7C476.4 176.9 479.1 177.5 486.7 177.8C498.1 178.3 505.8 176.9 516.8 172.4C521.4 170.5 525.6 169.2 526.1 169.6C528.1 170.8 528.9 175.0 529.1 184.4C529.4 195.6 529.0 196.2 520.5 200.0C507.6 205.9 485.5 208.3 471.5 205.6ZM604.8 206.0C589.3 203.2 579.2 198.2 569.4 188.5C556.6 175.9 550.4 158.7 550.6 136.5C550.8 122.6 552.9 112.7 558.0 102.3C564.9 88.3 575.6 78.5 589.8 73.2C598.8 69.9 615.4 69.1 625.4 71.4C650.3 77.3 665.2 97.6 666.7 128.0C667.4 141.8 666.2 147.6 662.4 149.0C661.0 149.6 644.2 150.0 623.5 150.0C603.5 150.0 586.9 150.3 586.6 150.8C585.8 152.1 589.5 161.7 592.4 165.9C602.2 179.9 624.7 182.2 649.8 171.8C656.1 169.2 657.4 168.9 658.6 170.2C660.5 172.1 661.7 191.7 660.1 194.7C658.7 197.5 649.9 201.6 640.2 204.1C631.5 206.3 612.1 207.4 604.8 206.0ZM1045.2 205.1C1026.0 200.9 1007.6 187.1 999.9 171.2C996.8 164.8 994.0 153.3 994.0 146.4C994.0 141.2 993.6 140.0 991.4 137.9C990.0 136.6 987.7 133.6 986.3 131.2C984.1 127.5 983.8 126.0 984.2 119.6C984.5 113.7 985.0 111.5 987.3 108.1C990.4 103.5 992.9 102.2 1000.7 101.1C1005.6 100.4 1006.5 99.8 1014.8 91.4C1025.0 81.0 1032.6 76.5 1046.7 72.6C1058.5 69.3 1067.0 69.2 1080.1 72.5C1094.8 76.1 1102.8 80.6 1113.2 91.1C1121.7 99.8 1122.0 99.9 1128.4 101.1C1140.4 103.1 1143.7 107.5 1143.9 121.3C1144.0 127.6 1142.5 131.5 1137.9 136.8C1136.1 138.8 1135.0 141.2 1135.0 142.9C1135.0 149.3 1131.7 162.9 1128.5 169.6C1124.1 178.7 1117.4 186.8 1109.1 192.9C1101.0 198.9 1098.2 200.3 1088.3 203.6C1077.6 207.1 1057.5 207.8 1045.2 205.1ZM337.3 203.0C336.1 202.5 334.8 201.1 334.5 199.8C334.2 198.5 334.1 169.9 334.2 136.2C334.5 83.0 334.7 74.8 336.0 74.0C337.8 72.8 360.0 72.7 361.7 73.8C362.4 74.3 363.7 78.4 364.6 83.1C365.5 87.7 366.6 91.9 367.0 92.3C367.4 92.8 368.9 91.2 370.3 88.8C373.7 83.0 382.0 75.4 387.8 72.7C391.5 71.0 394.4 70.5 401.2 70.5C413.9 70.5 413.8 70.4 411.7 87.7C410.6 96.8 409.5 101.9 408.5 102.9C407.4 104.1 405.3 104.4 400.5 104.2C390.7 103.7 383.8 106.1 378.1 111.8C369.8 120.1 369.7 121.0 369.0 163.7C368.6 192.3 368.2 201.2 367.2 202.2C365.6 203.8 340.7 204.5 337.3 203.0ZM689.7 202.5C688.9 201.8 688.0 199.2 687.6 196.8C687.3 194.4 687.2 166.3 687.4 134.3C687.7 89.6 688.0 75.7 689.0 74.5C690.0 73.3 692.8 73.0 702.6 73.0C716.9 73.0 716.3 72.5 718.1 84.1C718.8 88.2 719.6 91.9 720.0 92.4C720.5 92.8 722.3 90.8 724.2 87.9C732.8 74.5 748.6 67.3 761.8 70.9L766.0 72.1L766.0 77.3C765.9 86.5 763.3 102.3 761.5 103.6C760.5 104.3 757.6 104.6 753.6 104.3C740.3 103.2 729.7 109.6 724.9 121.6C722.6 127.3 722.5 128.5 722.0 164.5L721.5 201.4L719.0 202.7C715.3 204.6 691.6 204.5 689.7 202.5ZM786.0 202.7L783.5 201.4L783.2 111.5L783.0 21.5L785.1 19.7C786.9 18.3 789.3 18.0 800.6 18.0C818.2 18.0 819.8 18.6 824.3 27.7C827.3 33.6 843.9 70.7 864.2 116.9C867.7 124.8 870.9 131.3 871.5 131.4C872.0 131.4 882.4 108.8 894.6 81.0C906.8 53.2 918.0 28.3 919.4 25.7C923.3 18.6 926.0 17.8 943.2 18.2C955.7 18.5 957.3 18.7 958.6 20.4C960.7 23.3 960.7 198.7 958.6 201.6C957.3 203.3 955.7 203.5 943.0 203.8C927.4 204.2 924.7 203.4 923.7 198.4C923.2 195.7 924.2 141.6 925.6 101.5C926.0 87.4 925.9 80.8 925.2 81.5C924.7 82.0 919.5 94.0 913.7 108.0C894.8 153.7 884.9 176.5 883.6 177.8C882.0 179.5 868.9 180.4 863.5 179.3C859.8 178.6 859.2 177.9 856.3 172.0C853.1 165.8 826.4 102.3 820.5 87.3C819.0 83.3 817.2 80.0 816.7 80.0C816.1 80.0 816.0 82.3 816.3 85.8C816.6 88.9 817.4 116.0 818.1 145.9L819.4 200.3L817.1 202.1C815.1 203.7 813.0 204.0 801.6 204.0C793.1 204.0 787.6 203.5 786.0 202.7ZM1169.0 202.0C1167.0 200.0 1167.0 198.7 1167.0 138.4C1167.0 97.9 1167.4 76.2 1168.0 74.9C1169.0 73.2 1170.2 73.0 1181.5 73.0C1195.6 73.0 1196.1 73.3 1197.5 81.5C1198.6 88.9 1199.3 89.1 1205.2 83.4C1212.3 76.6 1215.4 74.5 1222.8 72.1C1230.3 69.5 1242.9 69.3 1251.5 71.5C1262.8 74.5 1272.1 82.4 1277.0 93.4C1282.4 105.3 1282.5 107.0 1282.5 155.2C1282.5 196.8 1282.4 200.1 1280.7 201.7C1279.2 203.3 1277.0 203.5 1265.0 203.5C1254.9 203.5 1250.7 203.1 1249.8 202.2C1248.8 201.2 1248.4 191.5 1248.0 158.7L1247.5 116.5L1244.7 110.8C1241.5 104.3 1237.5 101.3 1230.7 100.4C1220.0 98.9 1210.2 103.3 1205.2 111.9L1202.5 116.5L1202.0 158.8C1201.5 199.3 1201.4 201.2 1199.6 202.6C1198.1 203.6 1194.2 204.0 1184.3 204.0C1172.3 204.0 1170.8 203.8 1169.0 202.0ZM1310.7 203.3C1309.7 203.1 1308.5 201.7 1307.9 200.4C1307.4 198.9 1307.0 161.9 1307.0 108.2C1307.0 28.6 1307.2 18.2 1308.6 16.2C1310.0 14.1 1310.8 14.0 1324.5 14.0C1336.2 14.0 1339.1 14.3 1340.4 15.6C1341.8 17.0 1342.0 23.2 1342.0 68.6L1342.0 120.0L1345.5 120.0C1348.9 120.0 1349.5 119.4 1365.1 98.4C1373.9 86.5 1382.0 76.0 1383.1 74.9C1384.9 73.1 1386.4 73.0 1402.7 73.2C1415.1 73.4 1420.5 73.8 1420.7 74.7C1421.1 75.7 1409.5 91.5 1385.0 123.3C1379.2 130.8 1379.1 131.2 1380.4 133.8C1381.2 135.3 1390.9 150.2 1401.9 167.0C1413.1 184.1 1422.0 198.5 1422.0 199.8C1422.0 201.3 1421.2 202.4 1419.4 203.0C1415.6 204.5 1390.0 204.2 1387.1 202.7C1384.3 201.3 1383.5 200.1 1364.6 171.2L1350.1 149.0L1346.0 149.0L1342.0 149.0L1342.0 174.3C1342.0 194.6 1341.7 200.0 1340.6 201.6C1339.3 203.3 1337.8 203.5 1325.8 203.7C1318.5 203.8 1311.7 203.6 1310.7 203.3ZM1076.8 182.4C1089.9 179.8 1100.0 172.0 1101.6 163.4C1101.9 161.5 1101.7 157.9 1101.1 155.4C1100.0 151.0 1100.0 150.7 1103.9 144.9C1107.4 139.6 1110.0 132.1 1110.0 127.1C1110.0 121.8 1106.5 114.7 1101.8 110.5C1092.7 102.4 1079.5 102.2 1070.3 110.2C1067.9 112.3 1065.5 114.0 1065.1 114.0C1064.7 114.0 1062.0 112.2 1059.1 110.0C1052.5 105.2 1045.8 103.5 1038.2 105.0C1031.4 106.3 1030.0 107.1 1025.2 112.6C1022.2 115.9 1020.8 118.6 1020.0 122.6C1018.4 130.0 1019.4 135.1 1024.1 143.7C1027.4 149.8 1027.8 151.3 1027.0 153.5C1026.4 155.0 1026.0 158.3 1026.0 160.9C1026.0 176.9 1051.2 187.6 1076.8 182.4ZM252.3 178.6C258.5 176.8 262.7 173.6 266.1 168.2C268.6 164.2 269.0 162.6 269.0 156.4C269.0 152.1 268.5 148.8 267.9 148.4C267.3 148.1 262.0 147.5 256.1 147.2C238.3 146.4 229.2 150.7 227.5 160.8C225.2 174.6 237.2 183.2 252.3 178.6ZM1040.1 137.1C1035.5 132.5 1038.8 125.0 1045.5 125.0C1049.8 125.0 1053.0 127.9 1053.0 131.8C1053.0 135.9 1050.9 138.1 1046.3 138.7C1043.0 139.1 1041.8 138.8 1040.1 137.1ZM1078.5 136.5C1075.6 133.7 1075.4 132.0 1077.5 128.0C1078.8 125.4 1079.6 125.0 1083.0 125.0C1090.5 125.0 1093.9 132.6 1088.4 136.9C1084.9 139.7 1081.5 139.5 1078.5 136.5ZM500.7 122.3C501.8 119.5 499.2 109.7 496.2 105.5C491.7 99.0 486.9 96.9 477.9 97.2C471.6 97.5 469.7 98.0 466.2 100.3C463.9 101.8 460.9 104.7 459.5 106.8C456.9 110.7 453.9 120.7 454.7 122.8C455.1 123.7 460.6 124.0 477.6 124.0C497.7 124.0 500.1 123.8 500.7 122.3ZM632.2 118.5C631.9 111.5 627.9 103.9 622.9 100.4C617.6 96.8 608.2 95.9 601.5 98.4C596.6 100.3 590.8 106.2 588.6 111.5C586.6 116.1 585.6 121.6 586.5 123.0C586.9 123.7 594.3 124.0 609.8 123.8L632.5 123.5L632.2 118.5ZM1509.8 121.2C1510.9 113.4 1502.5 100.1 1495.1 98.0C1486.4 95.6 1477.3 97.5 1471.7 102.8C1466.6 107.6 1461.6 119.9 1463.5 123.0C1463.9 123.7 1471.3 124.0 1486.8 123.8C1509.5 123.5 1509.5 123.5 1509.8 121.2Z" /></symbol>
<symbol id="monke" viewBox="-3 3 54 42"><g fill="#fff" stroke="#fff" strokeWidth="5" strokeLinejoin="round"><circle cx="7" cy="23" r="6.6" /><circle cx="41" cy="23" r="6.6" /><ellipse cx="24" cy="23" rx="17.5" ry="16.5" /></g>
<g fill="#1C41BA"><circle cx="7" cy="23" r="6.6" /><circle cx="41" cy="23" r="6.6" /><ellipse cx="24" cy="23" rx="17.5" ry="16.5" /></g>
<circle cx="7" cy="23" r="3.3" fill="#FFFFFF" /><circle cx="41" cy="23" r="3.3" fill="#FFFFFF" />
<path d="M24 14.5c-2.2-2.6-5.4-3.4-8-2.4-3.8 1.4-5.2 5.8-4 9.6.5 1.6.2 3-.3 4.6-.9 3 .4 6.6 3.4 8.6 2.6 1.8 5.8 2.6 8.9 2.6s6.3-.8 8.9-2.6c3-2 4.3-5.6 3.4-8.6-.5-1.6-.8-3-.3-4.6 1.2-3.8-.2-8.2-4-9.6-2.6-1-5.8-.2-8 2.4z" fill="#FFFFFF" />
<circle cx="18.6" cy="20.6" r="3.1" fill="#112873" /><circle cx="29.4" cy="20.6" r="3.1" fill="#112873" />
<circle cx="19.7" cy="19.4" r="1.15" fill="#fff" /><circle cx="30.5" cy="19.4" r="1.15" fill="#fff" />
<ellipse cx="14.8" cy="26.4" rx="2.4" ry="1.5" fill="#FF8FA8" opacity=".85" /><ellipse cx="33.2" cy="26.4" rx="2.4" ry="1.5" fill="#FF8FA8" opacity=".85" />
<circle cx="22.7" cy="26" r=".85" fill="#112873" /><circle cx="25.3" cy="26" r=".85" fill="#112873" />
<path d="M20.6 29.2q3.4 3.2 6.8 0" fill="none" stroke="#112873" strokeWidth="1.5" strokeLinecap="round" />
</symbol>
<symbol id="ic-x" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></symbol>
<symbol id="ic-ok" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></symbol>
<symbol id="ic-heart" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21s-7.5-4.6-9.3-9.6C1.6 8.2 3.6 4.5 7.2 4.5c2 0 3.4 1.1 4.8 2.8 1.4-1.7 2.8-2.8 4.8-2.8 3.6 0 5.6 3.7 4.5 6.9C19.5 16.4 12 21 12 21z" /></symbol>
<symbol id="lg-microsoft" viewBox="0 0 256 256"><path fill="#f1511b" d="M121.666 121.666H0V0h121.666z" /><path fill="#80cc28" d="M256 121.666H134.335V0H256z" /><path fill="#00adef" d="M121.663 256.002H0V134.336h121.663z" /><path fill="#fbbc09" d="M256 256.002H134.335V134.336H256z" /></symbol>
<symbol id="lg-docker" viewBox="0 0 256 185"><path fill="#2396ed" d="M250.716 70.497c-5.765-4-18.976-5.5-29.304-3.5c-1.2-10-6.725-18.749-16.333-26.499l-5.524-4l-3.844 5.75c-4.803 7.5-7.205 18-6.485 28c.24 3.499 1.441 9.749 5.044 15.249c-3.362 2-10.328 4.5-19.455 4.5H1.155l-.48 2c-1.682 9.999-1.682 41.248 18.014 65.247c14.892 18.249 36.99 27.499 66.053 27.499c62.93 0 109.528-30.25 131.386-84.997c8.647.25 27.142 0 36.51-18.75c.24-.5.72-1.5 2.401-5.249l.961-2zM139.986 0h-26.42v24.999h26.42zm0 29.999h-26.42v24.999h26.42zm-31.225 0h-26.42v24.999h26.42zm-31.225 0H51.115v24.999h26.421zM46.311 59.998H19.89v24.999h26.42zm31.225 0H51.115v24.999h26.421zm31.225 0h-26.42v24.999h26.42zm31.226 0h-26.422v24.999h26.422zm31.225 0H144.79v24.999h26.422z" /></symbol>
<symbol id="lg-planetscale" viewBox="0 0 256 256"><path d="M256 128.044c-.024 70.657-57.299 127.932-127.956 127.956ZM128 0c51.977 0 96.719 30.98 116.765 75.483L75.483 244.765a128 128 0 0 1-20.636-11.715L159.897 128H128l-90.51 90.51C14.327 195.345 0 163.345 0 128C0 57.308 57.308 0 128 0" /></symbol>
<symbol id="ic-heart-o" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><path d="M12 20s-7-4.3-8.7-9C2.3 8 4.2 5 7.3 5c1.9 0 3.3 1 4.7 2.7C13.4 6 14.8 5 16.7 5c3.1 0 5 3 4 6-1.7 4.7-8.7 9-8.7 9z" /></symbol>
<symbol id="ic-plus" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></symbol>
<symbol id="ic-l" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M15 5l-7 7 7 7" /></symbol>
<symbol id="ic-r" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M9 5l7 7-7 7" /></symbol>
</svg>

<header className="nav" id="nav">
<div className="wrap nav-in">
<a className="logo" href="/" aria-label="Career Monke home"><svg viewBox="0 0 1600 342" aria-hidden="true"><use href="#cm-logo" /></svg></a>
<a className="nav-link" href="/pricing">Pricing</a>
{/* The one control that has to know the session (owner, 18 Dec: a signed-in reader was told "Sign in" and sent to a
    login they did not need). It renders NOTHING until the answer arrives - a flash of "Sign in" for a signed-in reader
    is the same bug, faster - and the slot's width is reserved in CSS so the Pricing link cannot move when it fills. */}
<span className="nav-auth">
{signedIn === null ? null : signedIn
  ? <a className="nav-btn" href="/login">Sign in</a>
  : <a className="nav-btn" href="/login">Sign in</a>}
</span>
</div>
</header>

<main>
<section className="hero" id="top">
<div className="wrap hero-grid">
<div className="hero-head">
<p className="kicker">Scanning 2.8 million jobs everyday</p>
<h1 className="h1"><span className="w w1">Start</span> <span className="w w2">jobma<span className="xs">x</span><span className="xb" id="bigX">X</span>ing</span> <span className="w w3">with AI</span></h1>
</div>
<p className="sub">Find AI-matched jobs from verified employers, tailored to fit your actual skills</p>

<div className="deck-zone">
<div className="jobs">
<article className="card"><div className="c-top"><span className="tile"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></span><span className="c-co"><b>Microsoft</b><span>Engineering</span></span><span className="fit" role="img" aria-label="90% match"><svg viewBox="0 0 64 36" aria-hidden="true"><path d="M 46 34.5 H 18 A 16.5 16.5 0 0 1 18 1.5 H 46 A 16.5 16.5 0 0 1 46 34.5" stroke="#E2E8F0" strokeWidth="3" fill="none"/><path d="M 46 34.5 H 18 A 16.5 16.5 0 0 1 18 1.5 H 46 A 16.5 16.5 0 0 1 46 34.5" stroke="#d8ff49" strokeWidth="3" fill="none" pathLength="100" strokeDasharray="100" strokeDashoffset="10" strokeLinecap="round"/></svg><span className="fit-num tnum">90<small>%</small></span></span></div>
<h2 className="c-role">Software Engineer</h2><div className="c-tags"><span>Remote US</span><span>Remote</span><span>Staff / Lead</span></div>
<div className="c-act"><button className="c-like" type="button" aria-pressed="false" aria-label="Save Software Engineer at Microsoft"><svg className="h-o" width="18" height="18"><use href="#ic-heart-o" /></svg><svg className="h-f" width="18" height="18"><use href="#ic-heart" /></svg></button><a className="c-apply" href={viewJobsHref}>Apply <span className="ar">→</span></a></div></article>
<article className="card"><div className="c-top"><span className="tile"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></span><span className="c-co"><b>Docker</b><span>Engineering</span></span><span className="fit" role="img" aria-label="95% match"><svg viewBox="0 0 64 36" aria-hidden="true"><path d="M 46 34.5 H 18 A 16.5 16.5 0 0 1 18 1.5 H 46 A 16.5 16.5 0 0 1 46 34.5" stroke="#E2E8F0" strokeWidth="3" fill="none"/><path d="M 46 34.5 H 18 A 16.5 16.5 0 0 1 18 1.5 H 46 A 16.5 16.5 0 0 1 46 34.5" stroke="#d8ff49" strokeWidth="3" fill="none" pathLength="100" strokeDasharray="100" strokeDashoffset="5" strokeLinecap="round"/></svg><span className="fit-num tnum">95<small>%</small></span></span></div>
<h2 className="c-role">Senior Principal Forward Deployed Engineer</h2><div className="c-tags"><span>Remote</span><span>Senior</span></div>
<div className="c-act"><button className="c-like" type="button" aria-pressed="false" aria-label="Save Senior Principal Forward Deployed Engineer at Docker"><svg className="h-o" width="18" height="18"><use href="#ic-heart-o" /></svg><svg className="h-f" width="18" height="18"><use href="#ic-heart" /></svg></button><a className="c-apply" href={viewJobsHref}>Apply <span className="ar">→</span></a></div></article>
</div>
</div>

<div className="hero-cta">
<a className="btn btn-white" href={viewJobsHref}>View Jobs <span className="ar">→</span></a>

</div>
<div className="stats-wrap">
<div className="stats">
<div className="stat"><span className="stat-n"><svg><use href="#laurel" /></svg><span className="tnum" aria-hidden="true" data-to="3" data-suf="x">3x</span><span className="sr-only">3x</span><svg style={{ transform: 'scaleX(-1)' }}><use href="#laurel" /></svg></span><span className="stat-l">higher callback rate</span></div>
<div className="stat"><span className="stat-n"><svg><use href="#laurel" /></svg><span className="tnum" aria-hidden="true" data-to="94" data-suf="%">94%</span><span className="sr-only">94%</span><svg style={{ transform: 'scaleX(-1)' }}><use href="#laurel" /></svg></span><span className="stat-l">ATS keyword alignment</span></div>
<div className="stat"><span className="stat-n"><svg><use href="#laurel" /></svg><span className="tnum" aria-hidden="true" data-to="500" data-suf="k+">500k+</span><span className="sr-only">500k+</span><svg style={{ transform: 'scaleX(-1)' }}><use href="#laurel" /></svg></span><span className="stat-l">Fresh roles active daily</span></div>
</div>
<p className="foot-note">*Based on early access user surveys</p>
</div>
</div>
</section>
<CmJobHub />

<div className="tapes" aria-hidden="true">
<div className="tape t1"><div className="tape-track"><span className="ti">Verified jobs, direct from employers</span><span className="ti">Job maxxing starts here</span><span className="ti">Verified jobs, direct from employers</span><span className="ti">Job maxxing starts here</span><span className="ti">Verified jobs, direct from employers</span><span className="ti">Job maxxing starts here</span><span className="ti">Verified jobs, direct from employers</span><span className="ti">Job maxxing starts here</span><span className="ti">Verified jobs, direct from employers</span><span className="ti">Job maxxing starts here</span><span className="ti">Verified jobs, direct from employers</span><span className="ti">Job maxxing starts here</span></div></div>
<div className="tape t2"><div className="tape-track"><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></b>Software Engineer <span className="tj-c">· Microsoft</span><em className="tnum">90%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>Senior Principal Forward Deployed Engineer <span className="tj-c">· Docker</span><em className="tnum">95%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-planetscale" /></svg></b>Backend Engineer <span className="tj-c">· PlanetScale</span><em className="tnum">84%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></b>Data Analyst <span className="tj-c">· Microsoft</span><em className="tnum">92%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>ML Engineer <span className="tj-c">· Docker</span><em className="tnum">88%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-planetscale" /></svg></b>Product Analyst <span className="tj-c">· PlanetScale</span><em className="tnum">74%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>Platform Engineer <span className="tj-c">· Docker</span><em className="tnum">77%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></b>Software Engineer <span className="tj-c">· Microsoft</span><em className="tnum">90%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>Senior Principal Forward Deployed Engineer <span className="tj-c">· Docker</span><em className="tnum">95%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-planetscale" /></svg></b>Backend Engineer <span className="tj-c">· PlanetScale</span><em className="tnum">84%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></b>Data Analyst <span className="tj-c">· Microsoft</span><em className="tnum">92%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>ML Engineer <span className="tj-c">· Docker</span><em className="tnum">88%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-planetscale" /></svg></b>Product Analyst <span className="tj-c">· PlanetScale</span><em className="tnum">74%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>Platform Engineer <span className="tj-c">· Docker</span><em className="tnum">77%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></b>Software Engineer <span className="tj-c">· Microsoft</span><em className="tnum">90%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>Senior Principal Forward Deployed Engineer <span className="tj-c">· Docker</span><em className="tnum">95%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-planetscale" /></svg></b>Backend Engineer <span className="tj-c">· PlanetScale</span><em className="tnum">84%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></b>Data Analyst <span className="tj-c">· Microsoft</span><em className="tnum">92%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>ML Engineer <span className="tj-c">· Docker</span><em className="tnum">88%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-planetscale" /></svg></b>Product Analyst <span className="tj-c">· PlanetScale</span><em className="tnum">74%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>Platform Engineer <span className="tj-c">· Docker</span><em className="tnum">77%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></b>Software Engineer <span className="tj-c">· Microsoft</span><em className="tnum">90%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>Senior Principal Forward Deployed Engineer <span className="tj-c">· Docker</span><em className="tnum">95%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-planetscale" /></svg></b>Backend Engineer <span className="tj-c">· PlanetScale</span><em className="tnum">84%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></b>Data Analyst <span className="tj-c">· Microsoft</span><em className="tnum">92%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>ML Engineer <span className="tj-c">· Docker</span><em className="tnum">88%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-planetscale" /></svg></b>Product Analyst <span className="tj-c">· PlanetScale</span><em className="tnum">74%</em></span><span className="ti tj"><b className="tj-t"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></b>Platform Engineer <span className="tj-c">· Docker</span><em className="tnum">77%</em></span></div></div>
</div>

<section className="grind" id="compare">
<div className="wrap">
<h2 className="h2 vs-h2" data-in><span className="g-old">Usual Grind</span> <span className="g-vs">vs</span> <span className="g-new">Career Monke</span></h2>
<div className="vs" data-in>
<div className="vs-card old" aria-hidden="true"></div><div className="vs-card new" aria-hidden="true"></div>
<div className="vs-face old" role="img" aria-label="Tired, sweaty monkey"><svg className="mk-face" viewBox="0 0 120 120" aria-hidden="true"><g className="m-sad"><path d="M12 39L4 46V72L12 79Z M108 39L116 46V72L108 79Z" fill="#727B95"/><path d="M39 10H81L108 36V84L84 109H36L12 84V36Z" fill="#8C95AE"/><path d="M43 78H77L96 96.5L84 109H36L24 96.5Z" fill="#F1F2F6"/>
<g className="m-lid"><path d="M31 55H47A8 8 0 0 1 31 55Z" fill="#0B1437"/><path d="M73 55H89A8 8 0 0 1 73 55Z" fill="#0B1437"/></g><path d="M29 55H49" fill="none" stroke="#0B1437" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"/><path d="M71 55H91" fill="none" stroke="#0B1437" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"/>
<path d="M32 68Q39 71 46 68" fill="none" stroke="#0B1437" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/><path d="M74 68Q81 71 88 68" fill="none" stroke="#0B1437" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/><path d="M31 46Q38 45 46 40" fill="none" stroke="#0B1437" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"/><path d="M74 40Q82 45 89 46" fill="none" stroke="#0B1437" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"/><circle cx="57" cy="83" r="1.5" fill="#0B1437"/><circle cx="63" cy="83" r="1.5" fill="#0B1437"/>
<path className="m-wob" d="M47 98Q50.5 95 54 98Q57.5 101 61 98Q64.5 95 68 98Q71 100.5 73 98.5" fill="none" stroke="#0B1437" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"/>
<path className="m-tear" d="M99 24Q107 35 99 41Q91 35 99 24Z" fill="#8FD3FF" stroke="#0B1437" strokeWidth="2" strokeLinejoin="round"/>
</g></svg></div>
<div className="vs-face new" role="img" aria-label="Confident monkey"><svg className="mk-face" viewBox="0 0 120 120" aria-hidden="true"><g className="m-happy"><path d="M12 39L4 46V72L12 79Z M108 39L116 46V72L108 79Z" fill="#14309A"/><path d="M39 10H81L108 36V84L84 109H36L12 84V36Z" fill="#1C41BA"/><path d="M43 78H77L96 96.5L84 109H36L24 96.5Z" fill="#fff"/>
<g className="m-eyes"><path d="M29 52H49A10 10 0 0 1 29 52Z" fill="#0B1437"/><path d="M71 52H91A10 10 0 0 1 71 52Z" fill="#0B1437"/></g><path className="m-brow" d="M31 41.5Q38 33.5 50 33" fill="none" stroke="#0B1437" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"/><path d="M68.5 48.5Q79 43.5 88.5 47" fill="none" stroke="#0B1437" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"/><circle cx="57" cy="83" r="1.5" fill="#0B1437"/><circle cx="63" cy="83" r="1.5" fill="#0B1437"/>
<path d="M46 97Q57 98.5 67 95.2Q74 93 77.5 89.6Q79.6 87.6 79.2 85.6" fill="none" stroke="#0B1437" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"/>
<path className="m-heart" d="M101 12Q103 18 109 20Q103 22 101 28Q99 22 93 20Q99 18 101 12Z" fill="#D8FF49" stroke="#0B1437" strokeWidth="2" strokeLinejoin="round"/><path className="m-heart m-s2" d="M111 30.5Q113 33 115.5 35Q113 37 111 39.5Q109 37 106.5 35Q109 33 111 30.5Z" fill="#D8FF49" stroke="#0B1437" strokeWidth="2" strokeLinejoin="round"/>
</g></svg></div>
<h3 className="vs-h old">Usual Grind</h3><h3 className="vs-h new">Career Monke</h3>
<p className="vs-c old" style={{ gridRow: '3', '--r': '0' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="9" height="9"><use href="#ic-x" /></svg></span><span>800+ applicants per listing</span></p>
<p className="vs-c new" style={{ gridRow: '3', '--r': '0' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="11" height="11"><use href="#ic-ok" /></svg></span><span>Jobs matched to your resume</span></p>
<p className="vs-c old" style={{ gridRow: '4', '--r': '1' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="9" height="9"><use href="#ic-x" /></svg></span><span>Hours spent tailoring bullets</span></p>
<p className="vs-c new" style={{ gridRow: '4', '--r': '1' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="11" height="11"><use href="#ic-ok" /></svg></span><span>A match score for every role</span></p>
<p className="vs-c old" style={{ gridRow: '5', '--r': '2' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="9" height="9"><use href="#ic-x" /></svg></span><span>Resumes lost in the void</span></p>
<p className="vs-c new" style={{ gridRow: '5', '--r': '2' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="11" height="11"><use href="#ic-ok" /></svg></span><span>Verified listings only</span></p>
<p className="vs-c old" style={{ gridRow: '6', '--r': '3' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="9" height="9"><use href="#ic-x" /></svg></span><span>Ghost and expired reposts</span></p>
<p className="vs-c new" style={{ gridRow: '6', '--r': '3' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="11" height="11"><use href="#ic-ok" /></svg></span><span>Filter by role, location, work mode</span></p>
<p className="vs-c old end" style={{ gridRow: '7', '--r': '4' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="9" height="9"><use href="#ic-x" /></svg></span><span>Auto-rejected by the ATS</span></p>
<p className="vs-c new end" style={{ gridRow: '7', '--r': '4' } as React.CSSProperties}><span className="vs-i" aria-hidden="true"><svg width="11" height="11"><use href="#ic-ok" /></svg></span><span>Apply on the employer’s careers page</span></p>
</div>
</div>
</section>

<svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true"><defs>
<filter id="cmSticker" x="-30%" y="-30%" width="160%" height="160%"><feMorphology in="SourceAlpha" operator="dilate" radius="2.4" result="d" /><feFlood floodColor="#fff" /><feComposite in2="d" operator="in" result="o" /><feMerge><feMergeNode in="o" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
<linearGradient id="cmg-tech" gradientUnits="userSpaceOnUse" x1="2" y1="4" x2="22" y2="20"><stop offset="0" stopColor="#38BDF8" /><stop offset=".5" stopColor="#4F6BFF" /><stop offset="1" stopColor="#8B5CF6" /></linearGradient>
<linearGradient id="cmg-marketing" gradientUnits="userSpaceOnUse" x1="3" y1="6" x2="21" y2="18"><stop offset="0" stopColor="#FFB020" /><stop offset=".5" stopColor="#FF6A3D" /><stop offset="1" stopColor="#F43F8E" /></linearGradient>
<linearGradient id="cmg-hr" gradientUnits="userSpaceOnUse" x1="2" y1="3" x2="22" y2="21"><stop offset="0" stopColor="#34D399" /><stop offset=".55" stopColor="#10B981" /><stop offset="1" stopColor="#06B6D4" /></linearGradient>
<linearGradient id="cmg-analysis" gradientUnits="userSpaceOnUse" x1="3" y1="21" x2="21" y2="3"><stop offset="0" stopColor="#F97316" /><stop offset=".5" stopColor="#F59E0B" /><stop offset="1" stopColor="#FACC15" /></linearGradient>
</defs></svg>
<section className="hunt" id="features">
<div className="wrap">
<h2 className="h2">Features worth going bananas for</h2>
<div className="demos" id="demos"><div className="stage"><i className="bg" /><i className="bg" /><i className="bg" />
<article className="demo" id="matchDemo" data-in>
<h3 className="h3">Personalized AI job matches</h3>
<p className="d-p">Get matched to roles you&apos;re actually qualified for, with early alerts and zero fake listings.</p>
<div className="slot"><div className="slot-in mc-in"><div className="mc" id="mcCard" role="img" aria-label="Sample match: Senior Data Analyst at Microsoft, 95% overall. Experience level 95%, skill 93%, industry experience 96%.">
<div className="mc-back" aria-hidden="true"></div>
<div className="mc-card" aria-hidden="true">
<div className="mc-hd"><span className="mc-logo"><svg className="lg"><use href="#lg-microsoft" /></svg></span><span><span className="mc-pill">1 hour ago</span><span className="mc-t">Senior Data Analyst</span><span className="mc-co">Microsoft</span></span></div>
<svg width="0" height="0" style={{ position: 'absolute' }}><defs><linearGradient id="mcG" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#5B9BF8" /><stop offset="1" stopColor="#1C41BA" /></linearGradient></defs></svg>
<div className="mc-rings"><div className="mc-r"><div className="mc-ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle className="tr" cx="60" cy="60" r="52" /><circle className="pr" cx="60" cy="60" r="52" strokeDashoffset={16.3} style={{ transitionDelay: '500ms' }} /></svg><b className="tnum" data-n="95" data-d="500">95<small>%</small></b></div>Exp. Level</div><div className="mc-r"><div className="mc-ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle className="tr" cx="60" cy="60" r="52" /><circle className="pr" cx="60" cy="60" r="52" strokeDashoffset={22.9} style={{ transitionDelay: '650ms' }} /></svg><b className="tnum" data-n="93" data-d="650">93<small>%</small></b></div>Skill</div><div className="mc-r"><div className="mc-ring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle className="tr" cx="60" cy="60" r="52" /><circle className="pr" cx="60" cy="60" r="52" strokeDashoffset={13.1} style={{ transitionDelay: '800ms' }} /></svg><b className="tnum" data-n="96" data-d="800">96<small>%</small></b></div>Industry Exp.</div></div>
<p className="mc-h">Why you are a good fit</p>
<div className="mc-row"><span className="mc-chip ok"><svg width="13" height="13"><use href="#ic-ok" /></svg>Experience Level</span><span className="mc-sk"></span></div>
<div className="mc-row"><span className="mc-chip no"><svg width="11" height="11"><use href="#ic-x" /></svg>Education</span><span className="mc-sk"></span></div>
</div>
<div className="mc-badge" aria-hidden="true"><b className="tnum" data-n="95" data-d="350">95<small>%</small></b><span>Overall</span></div>
</div>
</div></div><a className="btn btn-ghost d-cta" href="/signup">Find my matches <span className="ar">→</span></a>
</article>

<article className="demo demo-globe" id="globeDemo">
<h3 className="h3">Find jobs globally &amp; locally</h3>
<p className="d-p">Spin the globe, zoom into any city, and tap to see every live open role there.</p>
<div className="slot"><div className="slot-in cm-gl"><div className="cm-globe" id="cmGlobe"><canvas id="cmCv" tabIndex={0} role="img" aria-label="Globe with job hubs in tech, marketing, HR and analysis. Drag or use the arrow keys to spin."></canvas><div className="cm-pins" id="cmPins" aria-hidden="true"></div></div></div></div><a className="btn btn-ghost d-cta" href="/pricing">View Job Radar <span className="ar">→</span></a>
</article>

<article className="demo" id="scanDemo" data-in>
<h3 className="h3">Verified jobs only</h3>
<p className="d-p">Verified employers and live listings, loaded fresh so you get hired faster.</p>
<div className="slot"><div className="slot-in"><div className="scan" id="scan">
<div className="scan-h"><img className="scan-logo" src="/careermonke-logo-final.webp" alt="" aria-hidden="true" /><span className="tnum">5 jobs checked</span></div>
<div className="beam"></div>
<div className="srow" data-ok="1"><span className="s-tile"><svg className="lg" aria-hidden="true"><use href="#lg-microsoft" /></svg></span><span className="s-main"><span className="s-role">Data Analyst</span><span className="s-meta">Microsoft, posted today</span></span><span className="s-stat"><svg width="14" height="14" className="i-ok"><use href="#ic-ok" /></svg><svg width="13" height="13" className="i-no"><use href="#ic-x" /></svg><span>Checking</span></span></div>
<div className="srow" data-ok="0"><span className="s-tile gh">?</span><span className="s-main"><span className="s-role">Data Lead</span><span className="s-meta">Reposted 9 times</span></span><span className="s-stat"><svg width="14" height="14" className="i-ok"><use href="#ic-ok" /></svg><svg width="13" height="13" className="i-no"><use href="#ic-x" /></svg><span>Checking</span></span></div>
<div className="srow" data-ok="1"><span className="s-tile"><svg className="lg" aria-hidden="true"><use href="#lg-docker" /></svg></span><span className="s-main"><span className="s-role">ML Engineer</span><span className="s-meta">Docker, direct from employer</span></span><span className="s-stat"><svg width="14" height="14" className="i-ok"><use href="#ic-ok" /></svg><svg width="13" height="13" className="i-no"><use href="#ic-x" /></svg><span>Checking</span></span></div>
<div className="srow" data-ok="0"><span className="s-tile gh">?</span><span className="s-main"><span className="s-role">Analyst</span><span className="s-meta">Expired 3 weeks ago</span></span><span className="s-stat"><svg width="14" height="14" className="i-ok"><use href="#ic-ok" /></svg><svg width="13" height="13" className="i-no"><use href="#ic-x" /></svg><span>Checking</span></span></div>
<div className="srow" data-ok="1"><span className="s-tile"><svg className="lg" aria-hidden="true"><use href="#lg-planetscale" /></svg></span><span className="s-main"><span className="s-role">Backend Engineer</span><span className="s-meta">PlanetScale, posted today</span></span><span className="s-stat"><svg width="14" height="14" className="i-ok"><use href="#ic-ok" /></svg><svg width="13" height="13" className="i-no"><use href="#ic-x" /></svg><span>Checking</span></span></div>
</div>

</div></div><a className="btn btn-ghost d-cta" href={viewJobsHref}>Explore jobs <span className="ar">→</span></a>
</article>
</div>
</div>
</div>
</section>

<section className="proof" id="reviews">
<div className="wrap">
<h2 className="h2">From early‑access users</h2>
<div className="tl" id="tl" tabIndex={0} role="region" aria-label="Reviews from early-access users">
<div className="tset">
<figure className="tcard"><span className="tq" aria-hidden="true">“</span><blockquote>The AI editor caught so many formatting flaws in my CV. Got two interview callbacks within 10 days of fixing my score.</blockquote><figcaption><span className="t-av ring" aria-hidden="true"><span>PV</span><img src="/images/avatars/female-1.webp" alt="" width={160} height={160} onError={(e) => { e.currentTarget.style.display = "none"; }} /></span><span><span className="t-name">Pooja Verma</span><span className="t-city">Pune</span></span></figcaption></figure>
<figure className="tcard"><span className="tq" aria-hidden="true">“</span><blockquote>Honestly didn't expect much but found an early-stage startup role here that wasn't on Naukri at all.</blockquote><figcaption><span className="t-av ring" aria-hidden="true"><span>RS</span><img src="/images/avatars/male-1.webp" alt="" width={160} height={160} onError={(e) => { e.currentTarget.style.display = "none"; }} /></span><span><span className="t-name">Rohan S.</span><span className="t-city">Bengaluru</span></span></figcaption></figure>
<figure className="tcard"><span className="tq" aria-hidden="true">“</span><blockquote>Resume review pointed out my bullets were way too wordy and gave me concrete fixes. Landed an interview 4 days later.</blockquote><figcaption><span className="t-av ring" aria-hidden="true"><span>MT</span><img src="/images/avatars/male-5.webp" alt="" width={160} height={160} onError={(e) => { e.currentTarget.style.display = "none"; }} /></span><span><span className="t-name">Marcus T.</span><span className="t-city">Chicago, IL</span></span></figcaption></figure>
</div>
</div>
</div>
</section>

<section className="founder" id="founder">
<div className="wrap f-in">
<div className="f-photo ring" role="img" aria-label="Photo of Orissa Lee Patnaik"><img src="/owner.jpg" alt="" width={800} height={800} /></div>
<h2 className="h2 f-h">Orissa here!</h2>
<p className="f-note">Growing up in the US and living in India showed me the friction of job hunting is universal. I&rsquo;ve watched my friends get disqualified unfairly by bots, and seen just how much competition exists on legacy sites. I built Career Monke to cut through the noise and give candidates leverage back. I want to take the workforce from saying &quot;AI took my job&quot; to &quot;AI got me hired.&quot;</p>
<p className="f-note">My belief—your hustle should be on the job, not spent finding one.</p>
<p className="f-sig"><b>Orissa Lee Patnaik</b><span>Creator of Career Monke</span></p>
<div className="f-soc">
<a href="https://www.instagram.com/orissa.patnaik" target="_blank" rel="noopener" aria-label="Instagram"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r=".8" fill="currentColor" /></svg></a>
<a href="https://www.linkedin.com/in/orissa-patnaik-85071a1aa" target="_blank" rel="noopener" aria-label="LinkedIn"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M8 10v7M8 7v.01M12 17v-4a2 2 0 0 1 4 0v4M12 10v7" /></svg></a>
<a href="mailto:support@careermonke.com" aria-label="Email"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m4 7 8 6 8-6" /></svg></a>
</div>
</div>
</section>

<section className="wall" aria-labelledby="w-h"><div className="wrap"><h2 className="h2" id="w-h">What job seekers are saying</h2><div className="wl"><ul className="wl-col wl-down"><li className="wl-card"><blockquote>“Honestly didn't expect much but found an early-stage startup role here that wasn't on Naukri at all. Resume score feature is quite strict though!”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-1.webp" alt="" width={28} height={28} /><i>RS</i></span><span><b>Rohan S.</b><small>Bengaluru</small></span></p></li><li className="wl-card"><blockquote>“Resume scanner is super helpful, pointed out missing action verbs immediately. Site took a few seconds to load the jobs list once, but good tool overall.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-2.webp" alt="" width={28} height={28} /><i>SM</i></span><span><b>Sneha M.</b><small>Hyderabad</small></span></p></li><li className="wl-card"><blockquote>“Tired of competing with 800 applicants on every single posting. Found a niche seed-round role listed here that fit my background cleanly.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-4.webp" alt="" width={28} height={28} /><i>BH</i></span><span><b>Brett H.</b><small>Austin, TX</small></span></p></li><li className="wl-card"><blockquote>“Applying for remote global roles from China is usually painful. This helped me find open global positions that never show up locally.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-5.webp" alt="" width={28} height={28} /><i>LW</i></span><span><b>Lin Wei</b><small>Shanghai</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“Honestly didn't expect much but found an early-stage startup role here that wasn't on Naukri at all. Resume score feature is quite strict though!”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-1.webp" alt="" width={28} height={28} /><i>RS</i></span><span><b>Rohan S.</b><small>Bengaluru</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“Resume scanner is super helpful, pointed out missing action verbs immediately. Site took a few seconds to load the jobs list once, but good tool overall.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-2.webp" alt="" width={28} height={28} /><i>SM</i></span><span><b>Sneha M.</b><small>Hyderabad</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“Tired of competing with 800 applicants on every single posting. Found a niche seed-round role listed here that fit my background cleanly.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-4.webp" alt="" width={28} height={28} /><i>BH</i></span><span><b>Brett H.</b><small>Austin, TX</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“Applying for remote global roles from China is usually painful. This helped me find open global positions that never show up locally.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-5.webp" alt="" width={28} height={28} /><i>LW</i></span><span><b>Lin Wei</b><small>Shanghai</small></span></p></li></ul><ul className="wl-col wl-up"><li className="wl-card"><blockquote>“The AI editor caught so many formatting flaws in my CV. Got two interview callbacks within 10 days of fixing my score.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-1.webp" alt="" width={28} height={28} /><i>PV</i></span><span><b>Pooja Verma</b><small>Pune</small></span></p></li><li className="wl-card"><blockquote>“Loved that it cuts through the usual sponsored listings garbage. Re-wrote my project points using the suggestions and my profile looks way sharper.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-3.webp" alt="" width={28} height={28} /><i>TD</i></span><span><b>Tanmay Das</b><small>Kolkata</small></span></p></li><li className="wl-card"><blockquote>“UI has a few rough edges, but the verified job feed is legit. Easily saved me 10+ hours of doomscrolling this week.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-4.webp" alt="" width={28} height={28} /><i>EC</i></span><span><b>Elena C.</b><small>Seattle, WA</small></span></p></li><li className="wl-card"><blockquote>“English resume scoring gave very practical suggestions for Western ATS systems. Fixed my grammar issues and boosted my score to 88.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-6.webp" alt="" width={28} height={28} /><i>CH</i></span><span><b>Chen Hao</b><small>Beijing</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“The AI editor caught so many formatting flaws in my CV. Got two interview callbacks within 10 days of fixing my score.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-1.webp" alt="" width={28} height={28} /><i>PV</i></span><span><b>Pooja Verma</b><small>Pune</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“Loved that it cuts through the usual sponsored listings garbage. Re-wrote my project points using the suggestions and my profile looks way sharper.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-3.webp" alt="" width={28} height={28} /><i>TD</i></span><span><b>Tanmay Das</b><small>Kolkata</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“UI has a few rough edges, but the verified job feed is legit. Easily saved me 10+ hours of doomscrolling this week.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-4.webp" alt="" width={28} height={28} /><i>EC</i></span><span><b>Elena C.</b><small>Seattle, WA</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“English resume scoring gave very practical suggestions for Western ATS systems. Fixed my grammar issues and boosted my score to 88.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-6.webp" alt="" width={28} height={28} /><i>CH</i></span><span><b>Chen Hao</b><small>Beijing</small></span></p></li></ul><ul className="wl-col wl-down"><li className="wl-card"><blockquote>“Job market is brutal right now, applying on LinkedIn felt useless. Found my current role listed here in the first week itself.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-2.webp" alt="" width={28} height={28} /><i>AK</i></span><span><b>Aditya K.</b><small>Gurgaon</small></span></p></li><li className="wl-card"><blockquote>“Such a clean concept. Most platforms just repost the same 50 corporate openings, but here I actually saw genuine hidden vacancies.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-3.webp" alt="" width={28} height={28} /><i>KR</i></span><span><b>Kavita R.</b><small>Mumbai</small></span></p></li><li className="wl-card"><blockquote>“Resume review pointed out my bullets were way too wordy and gave me concrete fixes. Landed an interview 4 days later.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-5.webp" alt="" width={28} height={28} /><i>MT</i></span><span><b>Marcus T.</b><small>Chicago, IL</small></span></p></li><li className="wl-card"><blockquote>“Very useful for discovering stealth and cross-border startups. Good tool, already recommended it to two college friends.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-6.webp" alt="" width={28} height={28} /><i>YZ</i></span><span><b>Yifei Z.</b><small>Shenzhen</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“Job market is brutal right now, applying on LinkedIn felt useless. Found my current role listed here in the first week itself.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-2.webp" alt="" width={28} height={28} /><i>AK</i></span><span><b>Aditya K.</b><small>Gurgaon</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“Such a clean concept. Most platforms just repost the same 50 corporate openings, but here I actually saw genuine hidden vacancies.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-3.webp" alt="" width={28} height={28} /><i>KR</i></span><span><b>Kavita R.</b><small>Mumbai</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“Resume review pointed out my bullets were way too wordy and gave me concrete fixes. Landed an interview 4 days later.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/male-5.webp" alt="" width={28} height={28} /><i>MT</i></span><span><b>Marcus T.</b><small>Chicago, IL</small></span></p></li><li className="wl-card" aria-hidden="true"><blockquote>“Very useful for discovering stealth and cross-border startups. Good tool, already recommended it to two college friends.”</blockquote><p className="wl-by"><span className="mq-av"><img src="/images/avatars/female-6.webp" alt="" width={28} height={28} /><i>YZ</i></span><span><b>Yifei Z.</b><small>Shenzhen</small></span></p></li></ul></div></div></section>
<section className="faq" id="faq">
<div className="wrap faq-in">
<div className="faq-head">
<h2 className="h2">Frequently asked questions</h2>
<p className="faq-more">Still have questions? <a href="/contact">Contact Us</a></p>
</div>
<div>
<div className="qa open"><button className="qa-b" type="button" aria-expanded="true" aria-controls="qa0"><span>How is Career Monke different from LinkedIn or Indeed?</span><span className="qa-i"><svg width="16" height="16"><use href="#ic-plus" /></svg></span></button><div className="qa-a" id="qa0"><div><p>We focus on verified, active openings straight from employers, not sponsored placements.</p></div></div></div>
<div className="qa"><button className="qa-b" type="button" aria-expanded="false" aria-controls="qa1"><span>Do you take a percentage of my compensation if I get hired?</span><span className="qa-i"><svg width="16" height="16"><use href="#ic-plus" /></svg></span></button><div className="qa-a" id="qa1"><div><p>No. Career Monke is not a staffing agency, headhunter or contingency recruiter.</p></div></div></div>
<div className="qa"><button className="qa-b" type="button" aria-expanded="false" aria-controls="qa2"><span>How often are the job feeds and ATS links updated?</span><span className="qa-i"><svg width="16" height="16"><use href="#ic-plus" /></svg></span></button><div className="qa-a" id="qa2"><div><p>Feeds are refreshed regularly and closed roles are removed.</p></div></div></div>
<div className="qa"><button className="qa-b" type="button" aria-expanded="false" aria-controls="qa3"><span>Can I filter jobs by remote status, country, and tech stack?</span><span className="qa-i"><svg width="16" height="16"><use href="#ic-plus" /></svg></span></button><div className="qa-a" id="qa3"><div><p>Yes, plus timezone and seniority.</p></div></div></div>
<div className="qa"><button className="qa-b" type="button" aria-expanded="false" aria-controls="qa4"><span>Do I apply directly on the company website?</span><span className="qa-i"><svg width="16" height="16"><use href="#ic-plus" /></svg></span></button><div className="qa-a" id="qa4"><div><p>Yes. Listings link to official careers pages or ATS forms. No middleman forms.</p></div></div></div>
</div>
</div>
</section>

<section className="cta" id="preview">
<div className="cta-x" id="ctaX" aria-hidden="true">X</div>
<div className="wrap cta-in">
<h2 className="cta-h">Free preview</h2>
<p>No commitment. Just window shopping for your dream job. Job maxxing starts here.</p>
<div className="cta-btns">
<a className="btn btn-white" href={viewJobsHref}>View Jobs <span className="ar">→</span></a>
</div>
</div>
</section>
</main>

<footer className="foot">
<div className="wrap">
<div className="ft-top">
<div><p className="ft-tag">Verified jobs, direct from employers</p><a className="btn btn-accent" href={viewJobsHref}>View Jobs <span className="ar">→</span></a></div>
<div className="ft-cols">
<div><h4>Product</h4><a href="/jobs">Live Job Search</a><a href="/pricing">Pricing &amp; Plans</a>
{/* Row 110: the footer carried a second sign-in door to a reader who is already signed in. Guests keep the
    owner-supplied footer exactly; a signed-in reader does not see this link. The header control above is
    deliberate (owner, 18 Dec): it keeps its "Sign in" label for both readers and /login hands a signed-in reader on. */}
{signedIn !== true && <a href="/login">Member Sign In</a>}
<a href="/worldwide">Worldwide Directory</a><a href="mailto:support@careermonke.com">Support</a></div>
<div><h4>Company</h4><a href="/about">About Us</a><a href="/contact">Contact Us</a><a href="/privacy-policy">Privacy Policy</a><a href="/terms-and-conditions">Terms &amp; Conditions</a><a href="/refund-policy">Refund Policy</a><a href="https://x.com/careermonke">X (Twitter)</a><a href="https://linkedin.com/company/careermonke">LinkedIn</a></div>
</div>
</div>
</div>
<div className="wrap"><img className="ft-logo" src="/careermonke-logo-final.webp" alt="Career Monke" /></div>
<div className="wrap"><p className="ft-bot">© 2026 Olive Ridley Media Private Limited. All rights reserved.</p></div>
</footer>


<aside className="sb" aria-label="View jobs">
<img src="/careermonke-logo-final.webp" alt="Career Monke logo" width={56} height={12} />
<p><b>Career Monke</b><span>Verified jobs, direct from employers</span></p>
<a href={viewJobsHref}>View Jobs <span aria-hidden="true">→</span></a>
</aside>

    </div>
  );
}
