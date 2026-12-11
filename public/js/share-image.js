// Shared image page (/i/:token): copy link, and the phone's share sheet with the picture itself
// (WhatsApp status, Instagram stories, Facebook…), where the browser supports sharing files.
(function () {
  var copy = document.getElementById('share-copy');
  if (copy)
    copy.addEventListener('click', function () {
      var done = function () {
        copy.textContent = 'Link copied';
      };
      if (navigator.clipboard) navigator.clipboard.writeText(copy.dataset.url).then(done, done);
    });
  var btn = document.getElementById('share-native');
  if (!btn || !navigator.share) return;
  btn.hidden = false;
  btn.addEventListener('click', function () {
    var d = btn.dataset;
    fetch(d.image)
      .then(function (r) {
        return r.blob();
      })
      .then(function (blob) {
        var file = new File([blob], 'image.png', { type: blob.type || 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] }))
          return navigator.share({ files: [file], title: d.title, text: d.text });
        return navigator.share({ title: d.title, text: d.text, url: d.url });
      })
      .catch(function () {});
  });
})();
