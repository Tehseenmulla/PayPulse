// Schema ko immutable banata hai: save ke baad na update, na delete
const BLOCKED_OPERATIONS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
];

function makeImmutable(schema, label) {
  schema.pre('save', function () {
    if (!this.isNew) throw new Error(`${label} are immutable and cannot be modified`);
  });
  schema.pre(BLOCKED_OPERATIONS, function () {
    throw new Error(`${label} are immutable and cannot be modified or deleted`);
  });
}

module.exports = { makeImmutable };