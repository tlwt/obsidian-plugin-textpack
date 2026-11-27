// Replaces the "lie" Promise polyfill that JSZip loads (its scheduler uses <script>
// elements). Every Obsidian platform has native promises.
module.exports = Promise;
