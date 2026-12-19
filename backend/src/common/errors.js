// Controlled errors: status code ke saath message client ko dikhta hai
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = { ApiError };