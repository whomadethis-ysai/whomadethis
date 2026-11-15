// cloudfront-js-2.0, viewer-request, attached to /v/* (server SPEC 4.4).
// Tested by tests/rewrite-index.test.mjs.
function handler(event) {
  var req = event.request;
  var uri = req.uri;
  if (uri.endsWith('/')) {
    req.uri = uri + 'index.html';
    return req;
  }
  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (last.indexOf('.') === -1) {
    // Paths without an extension get a trailing slash with 301 (matches Next.js trailingSlash: true).
    var qs = Object.keys(req.querystring).map(function (k) {
      var v = req.querystring[k];
      return k + (v.value !== '' ? '=' + v.value : '');
    }).join('&');
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: { location: { value: uri + '/' + (qs ? '?' + qs : '') } }
    };
  }
  return req;
}
