/** Install guides per website platform (shown on the Install tab). */
export const GUIDES = [
  {
    key: 'html',
    name: 'Any website',
    steps: [
      'Open your site’s HTML template (often footer.html, layout or index.html).',
      'Paste the code just before the closing </body> tag.',
      'Save and publish. The chat button appears in the corner.',
    ],
  },
  {
    key: 'wordpress',
    name: 'WordPress',
    steps: [
      'Download the plugin below. Your assistant key is already inside.',
      'In WordPress, go to Plugins → Add New → Upload Plugin.',
      'Choose the zip file, click Install Now, then Activate.',
      'Visit your site: the chat appears on every page.',
    ],
  },
  {
    key: 'shopify',
    name: 'Shopify',
    steps: [
      'In Shopify admin, go to Online Store → Themes.',
      'Click ⋯ next to your live theme → Edit code.',
      'Open layout/theme.liquid and paste the code just before </body>.',
      'Click Save.',
    ],
  },
  {
    key: 'wix',
    name: 'Wix',
    steps: [
      'In your Wix dashboard, go to Settings → Custom code (under Advanced).',
      'Click + Add Custom Code and paste the code.',
      'Choose “All pages”, place it in “Body - end”, then Apply.',
    ],
  },
  {
    key: 'squarespace',
    name: 'Squarespace',
    steps: [
      'Go to Settings → Developer tools → Code injection (Website → Pages → Custom code on some plans).',
      'Paste the code in the Footer box.',
      'Click Save.',
    ],
  },
  {
    key: 'webflow',
    name: 'Webflow',
    steps: [
      'Open Site settings → Custom code.',
      'Paste the code in “Footer code”.',
      'Save, then publish your site.',
    ],
  },
  {
    key: 'gtm',
    name: 'Google Tag Manager',
    steps: [
      'In your container, click Tags → New → Tag configuration → Custom HTML.',
      'Paste the code.',
      'Under Triggering choose “All Pages”, save, then Submit to publish.',
    ],
  },
  {
    key: 'blogger',
    name: 'Blogger',
    steps: [
      'Go to Theme → ⋯ → Edit HTML.',
      'Find </body> and paste the code just before it.',
      'Click Save.',
    ],
  },
  {
    key: 'react',
    name: 'React / Next.js',
    steps: [
      'Add the script once in your root layout so it loads on every page.',
      'In Next.js use the Script component (below). In plain React, add it to public/index.html before </body>.',
    ],
    code: (embed) =>
      `import Script from 'next/script';\n\n// app/layout.jsx, inside <body>\n<Script src="${embed.scriptUrl}" data-bot="${embed.key}" strategy="afterInteractive" />`,
  },
];
